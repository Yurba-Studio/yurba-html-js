#include "js_engine_impl.h"
#include "js_codes.h"
#include <yurba/html/json.h>

namespace yurba::html::js
{
	void engine::impl::codec_event(net_event& e)
	{
		context c = cx();
		if(!codecs.contains(e.op))
		{
			// codec closed meanwhile: its decoded frames have no owner
			if(e.code == vcodec_frame) frame_store::get().drop(std::stoull(e.text));
			return;
		}

		if(e.code == vcodec_done || e.code == vcodec_flushed) codecs[e.op]->outstanding--;
		if(e.code == vcodec_error) codecs.erase(e.op);

		value payload = e.code == vcodec_chunk   ? c.array_buffer(e.data)
		                : e.code == vcodec_frame ? c.num(double(std::stoull(e.text)))
		                : e.code == vcodec_error ? c.str(e.data)
		                                         : c.int32(e.sb);

		value args[5] = {c.int32(e.op), c.int32(e.code), payload, c.num(e.number), c.boolean(e.flag)};
		hook("vcodec", 5, args);
	}

	bool engine::impl::codecs_busy() const
	{
		for(const auto& r : codecs)
			if(r.second->outstanding > 0) return true;
		return false;
	}

	void engine::impl::close_codecs()
	{
		for(auto& r : codecs)
			r.second->close();
		codecs.clear();
	}

	void engine::impl::drop_canvas_links()
	{
		if(canvas_links.empty()) return;

		std::lock_guard<std::mutex> guard(g_canvas_links_lock);
		for(const auto& l : canvas_links)
			g_canvas_links.erase(l.first);
		canvas_links.clear();
	}

	// the worker's pixels replace the element's canvas, at the worker's size
	void engine::impl::canvas_commit_event(net_event& e)
	{
		auto it = canvas_links.find(int_of<uint64_t>(e.number));
		if(it == canvas_links.end() || !doc) return;

		auto el = it->second.el.lock();
		el_canvas* cv = el ? canvas_of(el) : nullptr;
		int w = e.code;
		int h = e.sb;
		if(!cv || w <= 0 || h <= 0 || (!e.canvas && e.data.size() < size_t(w) * size_t(h) * 4)) return;

		document_container* container = doc->container();
		if(!cv->canvas() || it->second.width != w || it->second.height != h)
		{
			uint_ptr id = container->canvas_create(w, h);
			if(!id) return;
			if(cv->canvas())
			{
				root_frame->tainted_canvases.erase({container, cv->canvas()});
				container->canvas_destroy(cv->canvas());
			}
			cv->set_canvas(id);
			it->second.width = w;
			it->second.height = h;
		}

		if(e.canvas)
			container->canvas_take(cv->canvas(), e.canvas);
		else
			container->canvas_write(cv->canvas(), 0, 0, w, h, reinterpret_cast<const unsigned char*>(e.data.data()));

		if(e.flag)
			taint_canvas(cv->canvas());
		else
			root_frame->tainted_canvases.erase({container, cv->canvas()});

		changed(false);
	}

	// canvasLink(element, width, height): an id a worker commits to
	value engine::impl::n_canvas_link(const args& in)
	{
		impl* m = self(in.cx);
		element::ptr el = in.argc > 0 ? arg_node(in.cx, in[0]) : nullptr;
		if(!el || !canvas_of(el)) return in.cx.int32(0);
		uint64_t id = secret_id();
		{
			std::lock_guard<std::mutex> guard(g_canvas_links_lock);
			while(g_canvas_links.contains(id))
				id = secret_id();
			g_canvas_links[id] = m->inbox;
		}

		m->canvas_links[id] = {el, int_arg(in, 1), int_arg(in, 2)};
		return in.cx.num(double(id));
	}

	// canvasHandle(element): the canvas behind a <canvas>, which a worker may have replaced
	value engine::impl::n_canvas_handle(const args& in)
	{
		element::ptr el = in.argc > 0 ? arg_node(in.cx, in[0]) : nullptr;
		el_canvas* cv = el ? canvas_of(el) : nullptr;
		return in.cx.int64(cv ? static_cast<int64_t>(cv->canvas()) : 0);
	}

	// the page that shows a transferred canvas, null once it's gone
	std::shared_ptr<net_inbox> engine::impl::canvas_link_inbox(uint64_t link)
	{
		std::lock_guard<std::mutex> guard(g_canvas_links_lock);
		auto it = g_canvas_links.find(link);
		return it != g_canvas_links.end() ? it->second.lock() : nullptr;
	}

	// premultiplied BGRA pixels of a worker's canvas to the element it was transferred from
	// canvas: the worker's, which has these pixels; pixels null: they are read from it if they are needed
	bool engine::impl::push_canvas_commit(uint64_t link, uint_ptr canvas, int w, int h, const std::vector<unsigned char>* pixels)
	{
		std::shared_ptr<net_inbox> target = canvas_link_inbox(link);
		if(!target) return false;

		net_event e;
		e.kind = net_event::k_canvas_commit;
		e.number = double(link);
		e.code = w;
		e.sb = h;
		e.flag = canvas_tainted(canvas);
		e.canvas = doc->container()->canvas_share(canvas, w, h);

		std::vector<unsigned char> read;
		if(!e.canvas && !pixels)
		{
			if(!doc->container()->canvas_read(canvas, 0, 0, w, h, read)) return false;
			pixels = &read;
		}

		if(!e.canvas) e.data.assign(reinterpret_cast<const char*>(pixels->data()), pixels->size());
		target->push(std::move(e));
		return true;
	}

	// canvasCommit(link, canvas, width, height): sends this canvas's pixels to the linked element
	value engine::impl::n_canvas_commit(const args& in)
	{
		impl* m = self(in.cx);
		m->flush_canvas_ops();

		uint64_t link = int_of<uint64_t>(num_arg(in, 0));
		int32_t w = int_arg(in, 2);
		int32_t h = int_arg(in, 3);
		int64_t id = 0;
		if(in.argc > 1) in.cx.to_int64(id, in[1]);

		if(!m->doc || w <= 0 || h <= 0) return value::boolean(false);
		return value::boolean(m->push_canvas_commit(link, static_cast<uint_ptr>(id), w, h, nullptr));
	}

	uint64_t engine::impl::frame_arg(const args& in, int index)
	{
		double v = 0;
		if(in.argc > index) in.cx.to_number(v, in[index]);
		return int_of<uint64_t>(v);
	}

	// vfFromCanvas(canvas, width, height): a frame of the canvas's pixels, 0 if unreadable, false if tainted
	value engine::impl::n_vf_from_canvas(const args& in)
	{
		impl* m = self(in.cx);
		m->flush_canvas_ops();

		int64_t id = 0;
		int32_t w = 0;
		int32_t h = 0;
		if(in.argc > 0) in.cx.to_int64(id, in[0]);
		if(in.argc > 1) in.cx.to_int32(w, in[1]);
		if(in.argc > 2) in.cx.to_int32(h, in[2]);

		if(!m->doc || w <= 0 || h <= 0) return in.cx.int32(0);
		if(m->canvas_tainted(static_cast<uint_ptr>(id))) return value::boolean(false);

		std::vector<unsigned char> pixels;
		if(!m->doc->container()->canvas_read(static_cast<uint_ptr>(id), 0, 0, w, h, pixels) || pixels.size() < size_t(w) * size_t(h) * 4)
		{
			return in.cx.int32(0);
		}

		html::video_picture p;
		p.width = w;
		p.height = h;
		p.pixels = std::make_shared<const std::vector<uint8_t>>(std::move(pixels));

		return frame_value(in.cx, frame_store::get().put(std::move(p)));
	}

	// vfFromBytes(bytes, format, codedWidth, codedHeight): RGBA, RGBX, BGRA, BGRX, I420, NV12; tightly packed
	value engine::impl::n_vf_from_bytes(const args& in)
	{
		if(in.argc < 4) return in.cx.int32(0);

		std::string data = bytes_of(in.cx, in[0]);
		std::string format = in.cx.to_string(in[1]);
		int32_t w = 0;
		int32_t h = 0;
		in.cx.to_int32(w, in[2]);
		in.cx.to_int32(h, in[3]);
		if(w <= 0 || h <= 0 || int64_t(w) * h > int64_t(16384) * 16384) return in.cx.int32(0);

		auto out = std::make_shared<std::vector<uint8_t>>(size_t(w) * size_t(h) * 4);
		uint8_t* o = out->data();
		const uint8_t* s = reinterpret_cast<const uint8_t*>(data.data());
		size_t n = size_t(w) * size_t(h);
		std::shared_ptr<std::vector<uint8_t>> straight;

		auto clamp8 = [](int v)
		{
			return uint8_t(v < 0 ? 0 : v > 255 ? 255 : v);
		};

		if(format == "RGBA" || format == "RGBX" || format == "BGRA" || format == "BGRX")
		{
			if(data.size() < n * 4) return in.cx.int32(0);

			bool rgb = format[0] == 'R';
			bool alpha = format[3] == 'A';
			for(size_t i = 0; alpha && !straight && i < n; i++)
			{
				if(s[i * 4 + 3] != 255) straight = std::make_shared<std::vector<uint8_t>>(s, s + n * 4);
			}

			if(straight && rgb)
			{
				for(size_t i = 0; i < n; i++)
					std::swap((*straight)[i * 4], (*straight)[i * 4 + 2]);
			}

			for(size_t i = 0; i < n; i++, s += 4, o += 4)
			{
				uint8_t a = alpha ? s[3] : 255;
				uint8_t r = rgb ? s[0] : s[2];
				uint8_t g = s[1];
				uint8_t b = rgb ? s[2] : s[0];

				o[0] = uint8_t(b * a / 255);
				o[1] = uint8_t(g * a / 255);
				o[2] = uint8_t(r * a / 255);
				o[3] = a;
			}
		}
		else if(format == "I420" || format == "NV12")
		{
			int cw = (w + 1) / 2;
			int ch = (h + 1) / 2;
			if(data.size() < n + size_t(cw) * ch * 2) return in.cx.int32(0);

			const uint8_t* yp = s;
			const uint8_t* up = s + n;
			const uint8_t* vp = up + size_t(cw) * ch;
			bool nv12 = format == "NV12";

			for(int y = 0; y < h; y++)
			{
				for(int x = 0; x < w; x++, o += 4)
				{
					size_t ci = size_t(y / 2) * cw + x / 2;
					int c = (yp[size_t(y) * w + x] - 16) * 298;
					int d = (nv12 ? up[ci * 2] : up[ci]) - 128;
					int e = (nv12 ? up[ci * 2 + 1] : vp[ci]) - 128;

					o[0] = clamp8((c + 516 * d + 128) >> 8);
					o[1] = clamp8((c - 100 * d - 208 * e + 128) >> 8);
					o[2] = clamp8((c + 409 * e + 128) >> 8);
					o[3] = 255;
				}
			}
		}
		else
		{
			return in.cx.int32(0);
		}

		html::video_picture p;
		p.width = w;
		p.height = h;
		p.pixels = std::move(out);
		p.straight = std::move(straight);
		return frame_value(in.cx, frame_store::get().put(std::move(p)));
	}

	// vfFromTrack(track, lastSeq): [frame, seq, width, height] when the camera or screen has a newer frame
	value engine::impl::n_vf_from_track(const args& in)
	{
		impl* m = self(in.cx);
		int32_t track = 0;
		double last = 0;
		if(in.argc > 0) in.cx.to_int32(track, in[0]);
		if(in.argc > 1) in.cx.to_number(last, in[1]);

		auto it = m->tracks.find(track);
		if(it == m->tracks.end()) return value::null();

		html::capture_frame f = it->second.src->frame();
		if(!f.seq || !f.pixels || double(f.seq) == last || f.width <= 0 || f.height <= 0) return value::null();

		html::video_picture p;
		p.width = f.width;
		p.height = f.height;
		p.pixels = f.pixels;

		uint64_t id = frame_store::get().put(std::move(p));

		value a = in.cx.array();
		in.cx.set_index(a, 0, frame_value(in.cx, id));
		in.cx.set_index(a, 1, in.cx.num(double(f.seq)));
		in.cx.set_index(a, 2, in.cx.int32(f.width));
		in.cx.set_index(a, 3, in.cx.int32(f.height));
		return a;
	}

	// vfCrop(frame, x, y, width, height): a new frame of that rectangle, 0 if it's outside
	value engine::impl::n_vf_crop(const args& in)
	{
		html::video_picture p;
		if(in.argc < 5 || !frame_store::get().find(frame_arg(in, 0), p) || !p.pixels) return in.cx.int32(0);

		int32_t x = int_arg(in, 1);
		int32_t y = int_arg(in, 2);
		int32_t w = int_arg(in, 3);
		int32_t h = int_arg(in, 4);
		if(x < 0 || y < 0 || w <= 0 || h <= 0 || w > p.width - x || h > p.height - y) return in.cx.int32(0);

		auto cut = [&](const std::vector<uint8_t>& from)
		{
			auto out = std::make_shared<std::vector<uint8_t>>(size_t(w) * size_t(h) * 4);
			for(int row = 0; row < h; row++)
				std::memcpy(out->data() + size_t(row) * w * 4, from.data() + (size_t(y + row) * p.width + x) * 4, size_t(w) * 4);
			return out;
		};

		html::video_picture c;
		c.width = w;
		c.height = h;
		c.pixels = cut(*p.pixels);
		if(p.straight) c.straight = cut(*p.straight);
		c.timestamp = p.timestamp;
		return frame_value(in.cx, frame_store::get().put(std::move(c)));
	}

	value engine::impl::n_vf_close(const args& in)
	{
		frame_store::get().drop(frame_arg(in, 0));
		return value();
	}

	// vfInfo(frame): [width, height] or null
	value engine::impl::n_vf_info(const args& in)
	{
		html::video_picture p;
		if(!frame_store::get().find(frame_arg(in, 0), p)) return value::null();

		value a = in.cx.array();
		in.cx.set_index(a, 0, in.cx.int32(p.width));
		in.cx.set_index(a, 1, in.cx.int32(p.height));
		return a;
	}

	// vfRead(frame, format, x, y, width, height): the rectangle tightly packed, alpha unpremultiplied
	value engine::impl::n_vf_read(const args& in)
	{
		html::video_picture p;
		if(in.argc < 6 || !frame_store::get().find(frame_arg(in, 0), p) || !p.pixels) return value::null();

		std::string format = in.cx.to_string(in[1]);
		int32_t x = 0;
		int32_t y = 0;
		int32_t w = 0;
		int32_t h = 0;
		in.cx.to_int32(x, in[2]);
		in.cx.to_int32(y, in[3]);
		in.cx.to_int32(w, in[4]);
		in.cx.to_int32(h, in[5]);

		if(x < 0 || y < 0 || w <= 0 || h <= 0 || w > p.width - x || h > p.height - y) return value::null();

		const uint8_t* src = p.pixels->data();

		auto px = [&](int xx, int yy)
		{
			return src + (size_t(y + yy) * p.width + (x + xx)) * 4;
		};

		std::vector<uint8_t> out;
		if(format == "RGBA" || format == "RGBX" || format == "BGRA" || format == "BGRX")
		{
			out.resize(size_t(w) * h * 4);
			bool rgb = format[0] == 'R';
			const bool straight = p.straight != nullptr;
			if(straight) src = p.straight->data();

			for(int yy = 0; yy < h; yy++)
			{
				for(int xx = 0; xx < w; xx++)
				{
					const uint8_t* s = px(xx, yy);
					uint8_t* o = &out[(size_t(yy) * w + xx) * 4];
					uint8_t a = s[3];
					auto un = [a, straight](uint8_t v)
					{
						return straight || a == 255 || a == 0 ? v : uint8_t(std::min(255, v * 255 / a));
					};

					o[0] = un(rgb ? s[2] : s[0]);
					o[1] = un(s[1]);
					o[2] = un(rgb ? s[0] : s[2]);
					o[3] = format[3] == 'A' ? a : 255;
				}
			}
		}
		else if(format == "I420" || format == "NV12")
		{
			int cw = (w + 1) / 2;
			int ch = (h + 1) / 2;
			out.resize(size_t(w) * h + size_t(cw) * ch * 2);

			uint8_t* yp = out.data();
			uint8_t* up = yp + size_t(w) * h;
			uint8_t* vp = up + size_t(cw) * ch;

			auto clamp8 = [](int v)
			{
				return uint8_t(v < 0 ? 0 : v > 255 ? 255 : v);
			};

			for(int yy = 0; yy < h; yy++)
			{
				for(int xx = 0; xx < w; xx++)
				{
					const uint8_t* s = px(xx, yy);
					yp[size_t(yy) * w + xx] = clamp8(((66 * s[2] + 129 * s[1] + 25 * s[0] + 128) >> 8) + 16);
				}
			}

			bool nv12 = format == "NV12";
			for(int cy = 0; cy < ch; cy++)
			{
				for(int cx = 0; cx < cw; cx++)
				{
					const uint8_t* s = px(std::min(w - 1, cx * 2), std::min(h - 1, cy * 2));
					uint8_t u = clamp8(((-38 * s[2] - 74 * s[1] + 112 * s[0] + 128) >> 8) + 128);
					uint8_t v = clamp8(((112 * s[2] - 94 * s[1] - 18 * s[0] + 128) >> 8) + 128);
					size_t i = size_t(cy) * cw + cx;

					if(nv12)
					{
						up[i * 2] = u;
						up[i * 2 + 1] = v;
					}
					else
					{
						up[i] = u;
						vp[i] = v;
					}
				}
			}
		}
		else
		{
			return value::null();
		}

		return in.cx.array_buffer(out.data(), out.size());
	}

	// vfCanvas(frame): a detached canvas holding the frame, for drawImage; free it with canvasFree
	value engine::impl::n_vf_canvas(const args& in)
	{
		impl* m = self(in.cx);
		html::video_picture p;
		if(!m->doc || !frame_store::get().find(frame_arg(in, 0), p) || !p.pixels) return in.cx.int32(0);

		uint_ptr id = m->doc->container()->canvas_create(p.width, p.height);
		if(!id) return in.cx.int32(0);

		m->detached_canvases.insert(id);
		m->doc->container()->canvas_write(id, 0, 0, p.width, p.height, p.pixels->data());
		return in.cx.int64(static_cast<int64_t>(id));
	}

	html::video_codec_config engine::impl::codec_config(const args& in, int at)
	{
		html::video_codec_config c;
		if(in.argc > at) c.codec = in.cx.to_string(in[at]);

		int32_t w = 0;
		int32_t h = 0;
		double bitrate = 0;
		double fps = 0;

		if(in.argc > at + 1) in.cx.to_int32(w, in[at + 1]);
		if(in.argc > at + 2) in.cx.to_int32(h, in[at + 2]);
		if(in.argc > at + 3) in.cx.to_number(bitrate, in[at + 3]);
		if(in.argc > at + 4) in.cx.to_number(fps, in[at + 4]);

		c.width = w;
		c.height = h;
		c.bitrate = bitrate > 0 && bitrate < 4e9 ? uint32_t(bitrate) : 0;
		c.framerate = fps > 0 ? fps : 0;
		c.realtime = in.argc > at + 5 && in.cx.to_bool(in[at + 5]);
		return c;
	}

	// vcSupported(encoder, codec, width, height)
	value engine::impl::n_vc_supported(const args& in)
	{
		if(!g_video_codecs || in.argc < 2) return value::boolean(false);
		return value::boolean(g_video_codecs->supported(codec_config(in, 1), in.cx.to_bool(in[0])));
	}

	// vcCreate(encoder, codec, width, height, bitrate, framerate, realtime): its id; errors come as events
	value engine::impl::n_vc_create(const args& in)
	{
		impl* m = self(in.cx);
		if(!g_video_codecs || in.argc < 2) return in.cx.int32(0);

		auto r = std::make_shared<codec_runner>();
		r->id = m->next_codec++;
		r->encoder = in.cx.to_bool(in[0]);
		r->config = codec_config(in, 1);
		r->codecs = g_video_codecs;
		r->inbox = m->inbox;

		m->codecs[r->id] = r;
		std::thread(codec_runner::run, r).detach();
		return in.cx.int32(r->id);
	}

	std::shared_ptr<codec_runner> engine::impl::runner_arg(const args& in)
	{
		int32_t id = 0;
		if(in.argc > 0) in.cx.to_int32(id, in[0]);

		auto& all = self(in.cx)->codecs;
		auto it = all.find(id);
		return it == all.end() ? nullptr : it->second;
	}

	// vcEncode(codec, frame, timestamp, keyFrame)
	value engine::impl::n_vc_encode(const args& in)
	{
		auto r = runner_arg(in);
		if(!r || !r->encoder || in.argc < 4) return value::boolean(false);

		codec_runner::job j;
		if(!frame_store::get().find(frame_arg(in, 1), j.picture)) return value::boolean(false);

		double ts = 0;
		in.cx.to_number(ts, in[2]);
		j.picture.timestamp = int_of<int64_t>(ts);
		j.key = in.cx.to_bool(in[3]);

		r->outstanding++;
		r->push(std::move(j));
		return value::boolean(true);
	}

	// vcDecode(codec, bytes, timestamp, key)
	value engine::impl::n_vc_decode(const args& in)
	{
		auto r = runner_arg(in);
		if(!r || r->encoder || in.argc < 4) return value::boolean(false);

		codec_runner::job j;
		j.chunk.data = bytes_of(in.cx, in[1]);

		double ts = 0;
		in.cx.to_number(ts, in[2]);
		j.chunk.timestamp = int_of<int64_t>(ts);
		j.chunk.key = in.cx.to_bool(in[3]);

		r->outstanding++;
		r->push(std::move(j));
		return value::boolean(true);
	}

	// vcFlush(codec, token): vcodec_flushed with the token once everything before it is out
	value engine::impl::n_vc_flush(const args& in)
	{
		auto r = runner_arg(in);
		if(!r) return value::boolean(false);

		codec_runner::job j;
		j.kind = 1;

		int32_t token = 0;
		if(in.argc > 1) in.cx.to_int32(token, in[1]);
		j.token = token;

		r->outstanding++;
		r->push(std::move(j));
		return value::boolean(true);
	}

	value engine::impl::n_vc_close(const args& in)
	{
		auto r = runner_arg(in);
		if(!r) return value();

		r->close();
		self(in.cx)->codecs.erase(r->id);
		return value();
	}

	void engine::impl::capture_report()
	{
		bool cam = false;
		bool mic = false;
		bool screen = false;

		for(auto& t : tracks)
		{
			if(t.second.remote || t.second.src->ended()) continue;
			if(t.second.kind == html::capture_video)
				cam = true;
			else if(t.second.kind == html::capture_audio)
				mic = true;
			else
				screen = true;
		}

		if(cam == capture_camera && mic == capture_mic && screen == capture_screen) return;

		capture_camera = cam;
		capture_mic = mic;
		capture_screen = screen;
		h->capture_changed(cam, mic, screen);
	}

	void engine::impl::capture_event(net_event& e)
	{
		context c = cx();
		int id = 0;
		if(e.capture)
		{
			id = next_track++;
			tracks[id] = {std::make_shared<track_source>(e.capture), e.capture->kind()};
			capture_report();
		}

		value args[4] = {c.str("open"), c.int32(e.op), c.int32(id), c.str(e.data)};
		hook("capture", 4, args);
	}

	html::rtc_peer* engine::impl::rtc_peer_of(const args& in)
	{
		auto it = rtc_peers.find(int_arg(in, 0));
		return it == rtc_peers.end() ? nullptr : it->second.get();
	}

	// getStats without the addresses of this machine's interfaces, as Chrome gives it where the candidates have mDNS names
	static std::string mask_host_candidates(const std::string& text)
	{
		json::value answer = json::parse(text);
		for(auto& [key, stats] : answer.members)
		{
			if(key != "stats") continue;

			for(json::value& s : stats.items)
			{
				if(s["type"].str() != "local-candidate" || s["candidateType"].str() != "host") continue;

				for(auto& [name, v] : s.members)
					if((name == "address" || name == "ip") && v.is_string()) v.s.clear();
			}
		}

		return json::stringify(answer);
	}

	void engine::impl::rtc_event(net_event& e)
	{
		if(!rtc_peers.contains(e.op)) return; // closed: nothing reaches the page after close()

		if(e.text == "done")
		{
			auto masked = rtc_masked.find(e.op);
			if(masked != rtc_masked.end() && masked->second.erase(e.code)) e.data = mask_host_candidates(e.data);
		}

		rtc_activity = std::chrono::steady_clock::now();
		context c = cx();

		bool raw = e.text == "dcmessage" || e.text == "frame";
		value data = !raw ? c.str(e.data) : e.flag ? c.array_buffer(e.data) : c.str(e.data);
		value args[7] = {c.int32(e.op), c.str(e.text), c.int32(e.code), c.int32(e.sb), data, c.num(e.number), c.str(e.json)};
		hook("rtc", 7, args);
	}

	void engine::impl::close_peers()
	{
		auto peers = std::move(rtc_peers);
		rtc_peers.clear();
		rtc_masked.clear();

		for(auto& p : peers)
			p.second->close();
	}

	// players run in real time, so run_until_idle must not skip ahead while they are busy
	bool engine::impl::media_busy()
	{
		if(audio_jobs > 0 || codecs_busy()) return true;
		if(!rtc_peers.empty() && std::chrono::steady_clock::now() - rtc_activity < std::chrono::milliseconds(1500)) return true;
		if(media.empty()) return false;

		for(auto& r : media)
		{
			if(r.second.running) return true;
		}

		return std::chrono::steady_clock::now() - media_activity < std::chrono::milliseconds(1500);
	}

	auto engine::impl::media_of(int id) -> media_rec*
	{
		media_activity = std::chrono::steady_clock::now();

		auto it = media.find(id);
		if(it == media.end()) return nullptr;

		if(it->second.player.expired())
		{
			if(it->second.loader) it->second.loader->cancel(h);
			media.erase(it);
			return nullptr;
		}

		return &it->second;
	}

	std::shared_ptr<media_player> engine::impl::player_of(int id)
	{
		media_rec* r = media_of(id);
		return r ? r->player.lock() : nullptr;
	}

	void engine::impl::media_live(media_rec& r, double ms)
	{
		r.live_until = std::max(r.live_until, now() + ms);
		h->animation_frames_requested();
	}

	bool engine::impl::media_animating()
	{
		double t = -1;

		for(auto& r : media)
		{
			auto el = r.second.el.lock();
			if(el && (el->composited() || el->pip())) continue;
			if(r.second.running) return true;

			if(r.second.live_until > 0)
			{
				if(t < 0) t = now();
				if(r.second.live_until > t) return true;
			}
		}

		return false;
	}

	void engine::impl::poll_media()
	{
		bool repaint = false;
		double t = now();

		for(auto it = media.begin(); it != media.end();)
		{
			media_rec& r = it->second;
			if(!r.running && r.live_until <= t)
			{
				++it;
				continue;
			}

			auto player = r.player.lock();
			auto el = r.el.lock();
			if(!player || !el)
			{
				if(r.loader) r.loader->cancel(h);
				it = media.erase(it);
				continue;
			}

			if(el->composited() || el->pip())
			{
				++it;
				continue;
			}

			if(player->next_frame() && doc)
			{
				doc->repaint_element(el);
				repaint = true;
			}

			++it;
		}

		if(repaint && !loading) h->content_changed(false);
	}

	void engine::impl::media_unlinked(const element::ptr& el)
	{
		if(media.empty() || !el || el->is_text()) return;

		if(auto me = std::dynamic_pointer_cast<el_media>(el))
		{
			if(me->player()) media_removed.push_back(el);
		}

		for(const auto& c : el->children())
			media_unlinked(c);
	}

	void engine::impl::pause_removed_media()
	{
		auto removed = std::move(media_removed);
		media_removed.clear();

		for(auto& w : removed)
		{
			auto el = std::dynamic_pointer_cast<el_media>(w.lock());
			if(el && el->player() && !connected(el)) el->player()->pause();
		}
	}

	void engine::impl::media_event(const net_event& e)
	{
		media_rec* r = media_of(e.op); // media_activity
		if(!r) return;

		if(e.code == media_ev_volumechange && r->quiet_volume > 0)
		{
			r->quiet_volume--;
			update_audible();
			return;
		}

		if(e.code == media_ev_play || e.code == media_ev_playing)
			r->idle_since = 0;
		else if(!r->running || e.code == media_ev_pause || e.code == media_ev_ended)
			media_idle(*r);

		// the new source has its own data now
		if(e.code == media_ev_loadedmetadata && r->stale && r->sourced)
		{
			r->stale = false;
			r->update_silence();
		}

		switch(e.code)
		{
		case media_ev_play:
			r->running = true;
			h->animation_frames_requested();
			if(root_frame->background || r->offscreen) media_hidden(*r);
			break;
		case media_ev_pause:
		case media_ev_ended:
		case media_ev_emptied:
		case media_ev_error:
		case media_ev_abort:
			r->running = false;
			media_live(*r, 300);
			break;
		case media_ev_loadedmetadata:
		case media_ev_loadeddata:
		case media_ev_seeked:
		case media_ev_canplay:
		case media_ev_playing:
		case media_ev_frame_ready:
		case media_ev_format_change:
			media_live(*r, 1500);
			break;
		}

		if(e.code == media_ev_play || e.code == media_ev_playing || e.code == media_ev_pause || e.code == media_ev_ended ||
		   e.code == media_ev_emptied || e.code == media_ev_error || e.code == media_ev_abort || e.code == media_ev_volumechange ||
		   e.code == media_ev_loadedmetadata)
			update_audible();

		if(e.code == media_ev_loadedmetadata || e.code == media_ev_format_change || e.code == media_ev_frame_ready ||
		   e.code == media_ev_emptied)
		{
			auto el = r->el.lock();
			auto player = r->player.lock();
			if(el && player)
			{
				media_status st = player->status();
				if(el->set_video_size(e.code == media_ev_emptied ? 0 : st.video_width, e.code == media_ev_emptied ? 0 : st.video_height) &&
				   doc)
				{
					doc->mark_layout_dirty(el);
					changed(true);
				}
			}
		}

		if(e.sb < 0 && doc)
		{
			auto el = r->el.lock();
			if(el && el->get_attr("controls"))
			{
				doc->repaint_element(el);
				changed(false, true);
			}
		}

		context ctx = cx();
		value args[4] = {ctx.int32(e.op), ctx.int32(e.code), ctx.int32(e.sb), ctx.num(e.number)};
		hook("media", 4, args);
	}

	void engine::impl::audio_event(const net_event& e)
	{
		const auto what = static_cast<wa_event>(e.code);
		if(what == wa_event::audible_changed)
		{
			update_audible();
			return;
		}

		if((what == wa_event::offline_done || what == wa_event::decoded) && audio_jobs > 0) audio_jobs--;

		context ctx = cx();
		std::vector<value> args = {ctx.int32(e.op), ctx.int32(e.code), ctx.int32(e.sb)};

		if(what == wa_event::script_input || what == wa_event::offline_done || what == wa_event::decoded)
		{
			if(!e.text.empty())
				args.push_back(ctx.str(e.text));
			else
			{
				size_t n = size_t(e.number);
				size_t per = n ? e.data.size() / sizeof(float) / n : 0;

				value arr = ctx.array();
				for(uint32_t c = 0; c < n; c++)
					ctx.set_index(arr, c, ctx.array_buffer(e.data.data() + c * per * sizeof(float), per * sizeof(float)));
				args.push_back(arr);
			}
		}

		hook("audio", int(args.size()), args.data());
	}

	// the player's source is on its way out, but the player may show its data until the next one has loaded
	void engine::impl::media_rec::drop_source()
	{
		if(tainted) stale = true;
		tainted = false;
		sourced = false;
		update_silence();
	}

	// before the player gets the source
	void engine::impl::media_rec::set_source(bool foreign)
	{
		tainted = foreign;
		sourced = true;
		update_silence();
	}

	void engine::impl::media_rec::update_silence()
	{
		if(silent) *silent = tainted || stale;
	}

	void engine::impl::report_silent_media(const std::string& url)
	{
		h->console_message(console_info, "MediaElementAudioSource outputs zeroes due to CORS access restrictions for " + url);
	}

	void engine::impl::media_loader_event(const net_event& e)
	{
		for(auto& r : media)
		{
			if(!r.second.loader || r.second.loader->id != e.op) continue;

			if(e.kind == net_event::k_media_fetch)
			{
				if(!r.second.loader->has_access())
				{
					auto el = r.second.el.lock();
					r.second.loader->set_access(page_origin(), el ? el->get_attr("crossorigin") : nullptr);
				}
				r.second.loader->start(h);
				return;
			}

			auto player = r.second.player.lock();
			if(!player) return;

			if(r.second.loader->head_ok())
			{
				r.second.set_source(r.second.loader->tainted());
				if(r.second.silent && r.second.tainted) report_silent_media(r.second.loader->url);
				player->load(r.second.loader, r.second.loader->url);
			}
			else
			{
				std::string refused = r.second.loader->refused();
				if(!refused.empty())
				{
					auto el = r.second.el.lock();
					cors_state st;
					st.initiator = el && !el->is_video() ? "audio" : "video";
					st.url = r.second.loader->url;
					st.origin = r.second.loader->request_origin();
					cors_blocked(st, refused);
				}

				context ctx = cx();
				value args[4] = {ctx.int32(r.first), ctx.int32(99), ctx.int32(-1), ctx.num(0)};
				hook("media", 4, args);
			}

			return;
		}
	}

	void engine::impl::close_media()
	{
		for(auto& r : media)
		{
			if(r.second.loader) r.second.loader->cancel(h);
			if(auto el = r.second.el.lock()) el->set_player(nullptr);
		}

		media.clear();
		media_removed.clear();
		audio.clear();

		if(root_frame && root_frame != this && root_frame->alive()) root_frame->update_audible();
	}

	void engine::impl::close_network()
	{
		close_media();

		webgl.clear();

		if(speech)
		{
			speech->cancel();
			speech.reset();
		}

		if(doc)
		{
			for(auto id : detached_canvases)
				doc->container()->canvas_destroy(id);
		}

		detached_canvases.clear();
		close_codecs();
		close_peers();
		drop_canvas_links();
		recorders.clear();

		if(!broadcast_ids.empty())
		{
			std::lock_guard<std::mutex> guard(g_broadcast_lock);
			std::erase_if(g_broadcast, [&](const broadcast_entry& b) { return broadcast_ids.contains(b.id); });
			broadcast_ids.clear();
		}

		release_locks();

		if(!tracks.empty())
		{
			tracks.clear();
			capture_report();
		}

		{
			std::lock_guard<std::mutex> guard(inbox->mutex);
			inbox->alive = false;
			inbox->events.clear();
		}

		for(auto& op : net_ops)
		{
			if(op.second.worker)
				terminate_worker(*op.second.worker);
			else if(op.second.websocket)
				h->websocket_abort(op.second.host_id);
			else if(!op.second.keepalive)
				h->fetch_cancel(op.second.host_id);
		}

		net_ops.clear();
		pending_fetches = 0;
		open_sockets = 0;
	}

	bool engine::impl::dispatch(const value& target, const char* type, const value& init)
	{
		// the same types as activationTypes in 01-core.js
		static constexpr std::string_view activating[] = {"click", "mousedown", "mouseup", "keydown", "touchend"};
		if(std::ranges::contains(activating, std::string_view(type))) user_active = now();

		bool prevented = false;
		context c = cx();
		value fn = dispatch_fn.get(c);
		if(c.is_function(fn))
		{
			// no script of any frame running: the event's listeners run with an empty stack (their microtasks
			// run after each one)
			const bool fresh = (root_frame ? root_frame->tasks : depth) == 0;
			value args[4] = {target, c.str(type), init, value::boolean(fresh)};
			begin_task();
			{
				try_catch tc(c);
				value ret = c.call(fn, value(), 4, args);
				if(ret.is_exception())
					report_exception(tc);
				else
					prevented = c.to_bool(ret);
			}
			end_task();
		}

		return prevented;
	}

	double engine::impl::next_tree_timer_due() const
	{
		double ret = next_timer_due();
		for(const auto* frame : child_frames)
		{
			const double due = frame->next_tree_timer_due();
			if(due >= 0 && (ret < 0 || due < ret)) ret = due;
		}

		return ret;
	}

	double engine::impl::next_timer_due() const
	{
		if(focus_fixup_due) return now();

		double ret = media_idle_due;
		for(const auto& t : timers)
		{
			if(ret < 0 || t.due < ret) ret = t.due;
		}

		return ret;
	}

	// A player paused this long releases its decoder (media_player::suspend), like Chrome's idle suspend; not in
	// virtual time (yhrender, tests). Override with YURBA_HTML_MEDIA_IDLE_MS.
	double engine::impl::media_idle_ms()
	{
		static const double ms = getenv("YURBA_HTML_MEDIA_IDLE_MS") ? atof(getenv("YURBA_HTML_MEDIA_IDLE_MS")) : 15000;
		return ms;
	}

	void engine::impl::media_idle(media_rec& r)
	{
		if(frozen) return;

		r.idle_since = now();

		double due = r.idle_since + media_idle_ms();
		if(media_idle_due < 0 || due < media_idle_due)
		{
			media_idle_due = due;
			h->schedule(std::max(0.0, next_timer_due() - now()));
		}
	}

	void engine::impl::media_hidden(media_rec& r)
	{
		if(frozen) return;

		r.hidden_since = now();

		double due = r.hidden_since + media_hidden_ms();
		if(media_idle_due < 0 || due < media_idle_due)
		{
			media_idle_due = due;
			h->schedule(std::max(0.0, next_timer_due() - now()));
		}
	}

	void engine::impl::suspend_idle_media()
	{
		double t = now();
		media_idle_due = -1;

		for(auto& [id, r] : media)
		{
			if(r.hidden_since > 0)
			{
				if((!root_frame->background && !r.offscreen) || !r.running)
					r.hidden_since = 0;
				else if(t - r.hidden_since >= media_hidden_ms())
				{
					// not now (loading, stream source, audible): retried later
					auto player = r.player.lock();
					if(!player || player->suspend_playing())
						r.hidden_since = 0;
					else
						r.hidden_since = t;
				}

				if(r.hidden_since > 0)
				{
					double due = r.hidden_since + media_hidden_ms();
					if(media_idle_due < 0 || due < media_idle_due) media_idle_due = due;
				}
			}

			if(r.idle_since <= 0 || r.running) continue;
			if(t - r.idle_since >= media_idle_ms())
			{
				auto player = r.player.lock();
				if(!player) continue;

				media_status st = player->status();
				if(!st.paused && !st.ended) continue;

				// not now (still loading, stream source): retried later
				if(player->suspend())
					r.idle_since = 0;
				else
					r.idle_since = t;
			}

			if(r.idle_since > 0)
			{
				double due = r.idle_since + media_idle_ms();
				if(media_idle_due < 0 || due < media_idle_due) media_idle_due = due;
			}
		}
	}

	// WebRTC natives behind dom/17-webrtc.js; the peer is always argument 0
	std::string engine::impl::rtc_str(const args& in, int k)
	{
		return in.argc > k && !in[k].is_undefined() ? in.cx.to_string(in[k]) : std::string();
	}

	value engine::impl::n_rtc_available(const args& in)
	{
		(void) in;
		return value::boolean(bool(g_rtc_engine));
	}

	// rtcCreate(configJson) -> [peer] or [0, errorName, message]
	value engine::impl::n_rtc_create(const args& in)
	{
		impl* m = self(in.cx);
		value r = in.cx.array();
		std::shared_ptr<html::rtc_engine> eng = g_rtc_engine ? g_rtc_engine() : nullptr;
		std::string name;
		std::string message;
		int id = 0;

		if(eng && m->doc)
		{
			std::string json = rtc_str(in, 0);

			// as Chrome: a page that may use the camera or microphone sees real addresses, others mDNS names
			const bool exposed = m->h->permission("camera", false) == 1 || m->h->permission("microphone", false) == 1;
			if(exposed) json = json.size() > 2 ? "{\"exposeAddresses\":true," + json.substr(1) : "{\"exposeAddresses\":true}";

			auto link = std::make_shared<impl::rtc_link>();
			link->inbox = m->inbox;
			link->peer = m->next_rtc++;

			auto peer = eng->create_peer(json, link, name, message);
			if(peer)
			{
				m->rtc_peers[link->peer] = std::move(peer);
				if(!exposed) m->rtc_masked.try_emplace(link->peer);
				id = link->peer;
			}
		}
		else
		{
			name = "NotSupportedError";
			message = "WebRTC is not available.";
		}

		in.cx.set_index(r, 0, in.cx.int32(id));
		if(!id)
		{
			in.cx.set_index(r, 1, in.cx.str(name));
			in.cx.set_index(r, 2, in.cx.str(message));
		}

		return r;
	}

	// rtcCall(peer, op, method, json): the answer comes as an "rtc" hook "done" event
	value engine::impl::n_rtc_call(const args& in)
	{
		impl* m = self(in.cx);
		if(auto* p = m->rtc_peer_of(in))
		{
			m->rtc_activity = std::chrono::steady_clock::now();
			std::string method = rtc_str(in, 2);

			auto masked = m->rtc_masked.find(int_arg(in, 0));
			if(masked != m->rtc_masked.end() && method == "getStats") masked->second.insert(int_arg(in, 1));

			p->call(int_arg(in, 1), method, rtc_str(in, 3));
		}
		return value();
	}

	value engine::impl::n_rtc_query(const args& in)
	{
		auto* p = self(in.cx)->rtc_peer_of(in);
		return p ? in.cx.str(p->query(rtc_str(in, 1), rtc_str(in, 2))) : value::null();
	}

	// rtcTrack(peer, method, json, track): addTrack, addTransceiver, replaceTrack; track 0 = none
	value engine::impl::n_rtc_track(const args& in)
	{
		impl* m = self(in.cx);
		auto* p = m->rtc_peer_of(in);
		if(!p) return value::null();

		std::shared_ptr<html::capture_source> src;
		auto it = m->tracks.find(int_arg(in, 3));
		if(it != m->tracks.end()) src = it->second.src;

		return in.cx.str(p->track_call(rtc_str(in, 1), rtc_str(in, 2), std::move(src)));
	}

	// rtcReceiver(peer, transceiver) -> a track id for the remote track (0: none)
	value engine::impl::n_rtc_receiver(const args& in)
	{
		impl* m = self(in.cx);
		auto* p = m->rtc_peer_of(in);
		auto src = p ? p->receiver_source(int_arg(in, 1)) : nullptr;
		if(!src) return in.cx.int32(0);

		int id = m->next_track++;
		m->tracks[id] = {std::make_shared<track_source>(src), src->kind(), true};
		return in.cx.int32(id);
	}

	value engine::impl::n_rtc_negotiation(const args& in)
	{
		auto* p = self(in.cx)->rtc_peer_of(in);
		return value::boolean(p && p->negotiation_still_needed(uint32_t(num_arg(in, 1, 0))));
	}

	// rtcChannel(peer, json) -> [handle, propertiesJson]; handle 0 = the JSON is {"error":...}
	value engine::impl::n_rtc_channel(const args& in)
	{
		auto* p = self(in.cx)->rtc_peer_of(in);
		std::string out;
		int id = p ? p->open_channel(rtc_str(in, 1), out) : 0;
		if(!p) out = "{\"error\":{\"name\":\"InvalidStateError\",\"message\":\"The RTCPeerConnection's signalingState is 'closed'.\"}}";

		value r = in.cx.array();
		in.cx.set_index(r, 0, in.cx.int32(id));
		in.cx.set_index(r, 1, in.cx.str(out));
		return r;
	}

	// rtcSend(peer, channel, data, binary) -> false when the send queue is full
	value engine::impl::n_rtc_send(const args& in)
	{
		auto* p = self(in.cx)->rtc_peer_of(in);
		if(!p || in.argc < 3) return value::boolean(false);

		bool binary = in.argc > 3 && in.cx.to_bool(in[3]);
		return value::boolean(p->send(int_arg(in, 1), binary ? bytes_of(in.cx, in[2]) : in.cx.to_string(in[2]), binary));
	}

	// rtcFrame(peer, transceiver, sender, frame, data): an encoded frame goes on with this payload
	value engine::impl::n_rtc_frame(const args& in)
	{
		auto* p = self(in.cx)->rtc_peer_of(in);
		if(p && in.argc > 4) p->write_frame(int_arg(in, 1), in.cx.to_bool(in[2]), num_arg(in, 3, 0), bytes_of(in.cx, in[4]));
		return value();
	}

	value engine::impl::n_rtc_close_channel(const args& in)
	{
		if(auto* p = self(in.cx)->rtc_peer_of(in)) p->close_channel(int_arg(in, 1));
		return value();
	}

	value engine::impl::n_rtc_close(const args& in)
	{
		impl* m = self(in.cx);
		auto it = m->rtc_peers.find(int_arg(in, 0));
		if(it == m->rtc_peers.end()) return value();

		auto peer = std::move(it->second);
		m->rtc_masked.erase(it->first);
		m->rtc_peers.erase(it);

		peer->close();
		return value();
	}

	// rtcCaps(kind, sender) -> JSON or "null"
	value engine::impl::n_rtc_caps(const args& in)
	{
		auto eng = g_rtc_engine ? g_rtc_engine() : nullptr;
		return in.cx.str(eng ? eng->capabilities(rtc_str(in, 0), in.argc > 1 && in.cx.to_bool(in[1])) : std::string("null"));
	}

	value engine::impl::n_rtc_cert(const args& in)
	{
		auto eng = g_rtc_engine ? g_rtc_engine() : nullptr;
		return in.cx.str(eng ? eng->generate_certificate(rtc_str(in, 0))
		                     : std::string("{\"error\":{\"name\":\"NotSupportedError\",\"message\":\"WebRTC is not available.\"}}"));
	}

	value engine::impl::n_media_stream(const args& in)
	{
		impl* m = self(in.cx);
		int id = media_id(in);
		int video = int_arg(in, 1);
		int audio = int_arg(in, 2);

		impl::media_rec* r = m->media_of(id);
		if(!r || !m->doc) return value::boolean(false);

		auto me = r->el.lock();
		if(!me) return value::boolean(false);

		auto track = [&](int k) -> std::shared_ptr<html::capture_source>
		{
			auto it = m->tracks.find(k);
			return it == m->tracks.end() ? nullptr : it->second.src;
		};

		auto player = media::create_stream_player(std::make_shared<media_link>(m->inbox, id), track(video), track(audio));
		if(!player) return value::boolean(false);

		if(r->loader) r->loader->cancel(m->h);
		r->loader.reset();

		me->set_player(player);
		r->player = player;

		// a player of its own: nothing of the old source is left
		r->stale = false;
		r->set_source(false);

		impl* root = m->root_frame ? m->root_frame : m;
		if(root->audio_muted) player->set_output_muted(true);
		return value::boolean(true);
	}

	value engine::impl::n_recorder_supported(const args& in)
	{
		impl* m = self(in.cx);
		return value::boolean(m->doc && media::recorder_supports(in.argc > 0 ? in.cx.to_string(in[0]) : std::string()));
	}

	// recorderCreate(videoTrack, audioTrack, type, videoBits, audioBits)
	value engine::impl::n_recorder_create(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc) return in.cx.int32(0);

		auto track = [&](int k) -> std::shared_ptr<html::capture_source>
		{
			auto it = m->tracks.find(int_arg(in, k));
			return it == m->tracks.end() ? nullptr : it->second.src;
		};

		html::recorder_options o;
		o.mime_type = in.argc > 2 && in[2].is_string() ? in.cx.to_string(in[2]) : std::string();
		o.video_bits = int_of<uint32_t>(num_arg(in, 3, 2500000));
		o.audio_bits = int_of<uint32_t>(num_arg(in, 4, 128000));

		auto link = std::make_shared<impl::recorder_link>();
		link->inbox = m->inbox;
		link->id = m->next_recorder++;

		auto rec = media::recorder_create(track(0), track(1), o, link);
		if(!rec) return in.cx.int32(0);

		m->recorders[link->id] = rec;
		return in.cx.int32(link->id);
	}

	value engine::impl::n_recorder_call(const args& in)
	{
		impl* m = self(in.cx);
		int id = int_arg(in, 0);
		const auto op = static_cast<recorder_call>(int_arg(in, 1));

		auto it = m->recorders.find(id);
		if(it == m->recorders.end()) return value::boolean(false);

		switch(op)
		{
		case recorder_call::start:
			return value::boolean(it->second->start());
		case recorder_call::flush:
			it->second->flush();
			break;
		case recorder_call::pause:
			it->second->pause();
			break;
		case recorder_call::resume:
			it->second->resume();
			break;
		case recorder_call::stop:
			it->second->stop();
			break;
		}
		return value::boolean(true);
	}

	namespace
	{
		// a media element's sound for Web Audio: silence while the page may not read what the element plays
		class media_tap : public html::audio_capture_reader
		{
				std::shared_ptr<html::audio_capture_reader> m_reader;
				std::shared_ptr<std::atomic<bool>> m_silent;
				mutable int m_channels = 1; // as the consumer last heard it

			public:
				media_tap(std::shared_ptr<html::audio_capture_reader> reader, std::shared_ptr<std::atomic<bool>> silent)
					: m_reader(std::move(reader)), m_silent(std::move(silent))
				{
				}

				int sample_rate() const override { return m_reader->sample_rate(); }

				int channels() const override
				{
					m_channels = m_reader->channels();
					return m_channels;
				}

				bool live() const override { return m_reader->live(); }

				size_t available() const override { return m_reader->available(); }

				int read(float* out, int frames) override
				{
					int n = m_reader->read(out, frames);
					if(*m_silent && n > 0) std::fill(out, out + size_t(n) * m_channels, 0.0f);
					return n;
				}
		};
	} // namespace

	// false: the player can't hand over its sound and keeps playing it
	value engine::impl::n_wa_media(const args& in)
	{
		impl* m = self(in.cx);
		int32_t ctx = int_arg(in, 0);
		int32_t node = int_arg(in, 1);
		int32_t media = int_arg(in, 2);

		impl::audio_ctx* a = audio_by_id(m, ctx);
		impl::media_rec* r = m->media_of(media);
		if(!a || !r) return value::boolean(false);

		auto player = r->player.lock();
		if(!player) return value::boolean(false);

		auto reader = player->audio_tap();
		if(!reader) return value::boolean(false);

		r->silent = std::make_shared<std::atomic<bool>>(false);
		r->update_silence();

		if(r->tainted && r->loader) m->report_silent_media(r->loader->url);
		a->g->set_stream(node, std::make_shared<media_tap>(reader, r->silent));
		return value::boolean(true);
	}

	value engine::impl::n_wa_worklet(const args& in)
	{
		impl* m = self(in.cx);
		impl::audio_ctx* a = audio_of(m, in);
		if(!a) return in.cx.int32(0);
		if(a->worklet_op) return in.cx.int32(a->worklet_op);

		std::shared_ptr<host> net = m->h->worker_host(m->url);
		if(!net) return in.cx.int32(0);

		auto link = std::make_shared<worker_link>();
		int op = m->next_net_op++;
		link->page = m->inbox;
		link->op = op;

		auto pipe = std::make_shared<webaudio::worklet_pipe>();
		pipe->realtime = !a->offline;
		std::weak_ptr<worker_link> weak = link;
		pipe->wake = [weak]
		{
			if(auto l = weak.lock()) l->notify();
		};

		net_op entry;
		entry.worker = link;
		m->net_ops[op] = entry;

		// the worklet scope reads its sample rate from this name
		std::string name = std::string(1, '\x01') + "audioworklet:" + std::to_string(a->g->sample_rate());

		try
		{
			std::thread(run_worker, link, net, m->url, std::string(), true, name, false, pipe).detach();
		}
		catch(...)
		{
			m->net_ops.erase(op);
			return in.cx.int32(0);
		}

		a->worklet = pipe;
		a->worklet_link = link;
		a->worklet_op = op;
		a->g->set_worklet(pipe);
		return in.cx.int32(op);
	}

	value engine::impl::n_wa_param(const args& in)
	{
		int32_t ctx = int_arg(in, 0);
		int32_t node = int_arg(in, 1);
		double def = num_arg(in, 2);
		double lo = num_arg(in, 3);
		double hi = num_arg(in, 4);
		bool arate = in.argc > 5 && in.cx.to_bool(in[5]);

		if(impl::audio_ctx* a = audio_by_id(self(in.cx), ctx)) a->g->add_param(node, def, lo, hi, arate);
		return value();
	}

	value engine::impl::n_wa_outputs(const args& in)
	{
		int32_t ctx = int_arg(in, 0);
		int32_t node = int_arg(in, 1);
		if(in.argc < 3 || !in[2].is_array()) return value();

		std::vector<int> ch;
		int64_t n = std::min<int64_t>(64, in.cx.length(in[2]));
		for(uint32_t i = 0; i < (uint32_t) n; i++)
			ch.push_back(std::clamp(in.cx.to_int32(in.cx.get_index(in[2], i)), 1, 32));

		if(impl::audio_ctx* a = audio_by_id(self(in.cx), ctx)) a->g->set_output_channels(node, ch);
		return value();
	}

	value engine::impl::n_wa_stream(const args& in)
	{
		impl* m = self(in.cx);
		int32_t ctx = int_arg(in, 0);
		int32_t node = int_arg(in, 1);
		int32_t track = int_arg(in, 2);

		impl::audio_ctx* a = audio_by_id(m, ctx);
		auto it = m->tracks.find(track);
		if(!a || it == m->tracks.end()) return value::boolean(false);

		auto reader = it->second.src->audio_reader();
		if(!reader) return value::boolean(false);

		a->g->set_stream(node, reader);
		return value::boolean(true);
	}

	// waStreamDest(ctx, node, label) -> track: a MediaStreamAudioDestinationNode's stream
	value engine::impl::n_wa_stream_dest(const args& in)
	{
		impl* m = self(in.cx);
		impl::audio_ctx* a = audio_by_id(m, int_arg(in, 0));
		if(!a) return in.cx.int32(0);

		auto sink = std::make_shared<webaudio::stream_sink>();
		a->g->set_sink(int_arg(in, 1), sink);

		auto src = std::make_shared<fed_source>(in.argc > 2 ? in.cx.to_string(in[2]) : std::string(), sink, a->g->sample_rate());

		int id = m->next_track++;
		m->tracks[id] = {std::make_shared<track_source>(src), html::capture_audio, true, src};
		return in.cx.int32(id);
	}

	value engine::impl::n_media_create(const args& in)
	{
		impl* m = self(in.cx);
		NODE_ARG(el, 0);
		auto me = std::dynamic_pointer_cast<el_media>(el);
		if(!me || !m->doc) return in.cx.int32(0);

		int id = m->next_media++;
		auto player = media::create_player(std::make_shared<media_link>(m->inbox, id), me->is_video());
		if(!player) return in.cx.int32(0);

		me->set_player(player);

		// the elements the page dropped, with the data they had loaded
		std::erase_if(m->media,
		              [m](const auto& rec)
		              {
						  if(!rec.second.el.expired()) return false;
						  if(rec.second.loader) rec.second.loader->cancel(m->h);
						  return true;
					  });

		impl::media_rec r;
		r.el = me;
		r.player = player;

		impl* root = m->root_frame ? m->root_frame : m;
		if(root->audio_muted && player->set_output_muted(true)) r.quiet_volume++;

		m->media[id] = r;
		return in.cx.int32(id);
	}

	// mediaLoad(id, url, bytes or null, type)
	value engine::impl::n_media_load(const args& in)
	{
		impl* m = self(in.cx);
		int id = media_id(in);
		if(in.argc < 2) return value::boolean(false);

		std::string url = in.cx.to_string(in[1]);
		std::string type = in.argc > 3 ? in.cx.to_string(in[3]) : std::string();

		impl::media_rec* r = m->media_of(id);
		if(!r) return value::boolean(false);

		if(r->loader) r->loader->cancel(m->h);

		auto loader = std::make_shared<media_loader>(m->next_loader++, url);
		loader->m_inbox = m->inbox;
		r->loader = loader;
		r->drop_source();

		uint8_t* data = nullptr;
		size_t size = 0;
		if(in.argc > 2 && in[2].is_array_buffer() && in.cx.array_buffer_data(in[2], data, size))
		{
			loader->set_bytes(std::string(reinterpret_cast<const char*>(data), size), type);
			r->set_source(false);
			if(auto player = r->player.lock()) player->load(loader, loader->url);
		}
		else
		{
			// after this script, which may still set crossorigin (Chrome selects the source in a task too)
			net_event e;
			e.op = loader->id;
			e.kind = net_event::k_media_fetch;
			m->inbox->push(std::move(e));
		}

		return value::boolean(true);
	}

	value engine::impl::n_media_attach(const args& in)
	{
		impl* m = self(in.cx);
		impl::media_rec* r = m->media_of(media_id(in));
		if(!r) return value::boolean(false);

		if(r->loader) r->loader->cancel(m->h);
		r->loader.reset();
		r->drop_source();
		r->set_source(false); // the page brings the data itself

		auto player = r->player.lock();
		return value::boolean(player && player->attach_source());
	}

	value engine::impl::n_media_unload(const args& in)
	{
		impl* m = self(in.cx);
		impl::media_rec* r = m->media_of(media_id(in));
		if(!r) return value();

		if(r->loader) r->loader->cancel(m->h);
		r->loader.reset();
		r->drop_source();
		r->running = false;

		if(auto player = r->player.lock()) player->unload();
		return value();
	}

	// (media, media_call, value); seek: (media, seek, time, fast)
	value engine::impl::n_media_call(const args& in)
	{
		impl* m = self(in.cx);
		auto player = m->player_of(media_id(in));
		if(!player) return value();

		double a = num_arg(in, 2);
		double b = num_arg(in, 3);

		switch(static_cast<media_call>(int_arg(in, 1, -1)))
		{
		case media_call::play:
			player->play();
			break;
		case media_call::pause:
			player->pause();
			break;
		case media_call::seek:
			player->seek(a, b != 0);
			if(impl::media_rec* r = m->media_of(media_id(in))) m->media_live(*r, 1500);
			break;
		case media_call::volume:
			player->set_volume(a);
			break;
		case media_call::muted:
			player->set_muted(a != 0);
			break;
		case media_call::rate:
			player->set_rate(a);
			break;
		case media_call::loop:
			player->set_loop(a != 0);
			break;
		case media_call::preload:
			player->set_preload(static_cast<int>(a));
			break;
		}
		return value();
	}

	// [currentTime, duration, paused, ended, seeking, readyState, networkState, error, videoWidth, videoHeight,
	// buffered ranges, seekable ranges]
	value engine::impl::n_media_status(const args& in)
	{
		impl* m = self(in.cx);
		auto player = m->player_of(media_id(in));
		if(!player) return value::null();

		media_status st = player->status();
		value arr = in.cx.array();
		uint32_t i = 0;
		for(double v :
		    {st.current_time, st.duration, st.paused ? 1.0 : 0.0, st.ended ? 1.0 : 0.0, st.seeking ? 1.0 : 0.0, double(st.ready_state),
		     double(st.network_state), double(st.error), double(st.video_width), double(st.video_height)})
			in.cx.set_index(arr, i++, in.cx.num(v));

		time_ranges(in.cx, st.buffered, arr, i);
		time_ranges(in.cx, st.seekable, arr, i);
		return arr;
	}

	value engine::impl::n_media_can_play(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 1 || !m->doc) return in.cx.str("");
		return in.cx.str(media::can_play(in.cx.to_string(in[0]), in.argc > 1 && in.cx.to_bool(in[1])));
	}

	// source buffer id, or a DOMException name
	value engine::impl::n_mse_add(const args& in)
	{
		impl* m = self(in.cx);
		auto player = m->player_of(media_id(in));
		if(!player || in.argc < 2) return in.cx.str("InvalidStateError");

		std::string error;
		int sb = player->add_source_buffer(in.cx.to_string(in[1]), error);
		return sb >= 0 ? in.cx.int32(sb) : in.cx.str(error);
	}

	// (media, source buffer, mse_call, value, value)
	value engine::impl::n_mse_call(const args& in)
	{
		impl* m = self(in.cx);
		auto player = m->player_of(media_id(in));
		if(!player) return value();

		int sb = int_arg(in, 1, -1);
		double a = num_arg(in, 3);
		double b = num_arg(in, 4);

		switch(static_cast<mse_call>(int_arg(in, 2, -1)))
		{
		case mse_call::remove_buffer:
			player->remove_source_buffer(sb);
			m->eme_streams.erase({media_id(in), sb});
			break;
		case mse_call::abort:
			player->abort(sb);
			break;
		case mse_call::timestamp_offset:
			player->set_timestamp_offset(sb, a);
			break;
		case mse_call::append_window:
			player->set_append_window(sb, a, b);
			break;
		case mse_call::sequence_mode:
			player->set_sequence_mode(sb, a != 0);
			break;
		case mse_call::remove_range:
			return value::boolean(player->remove(sb, a, b));
		case mse_call::duration:
			player->set_duration(a);
			break;
		case mse_call::end_of_stream:
			player->end_of_stream(static_cast<int>(a));
			break;
		case mse_call::source_state:
			return in.cx.int32(player->source_state());
		}
		return value();
	}

	value engine::impl::n_mse_append(const args& in)
	{
		impl* m = self(in.cx);
		auto player = m->player_of(media_id(in));
		if(!player || in.argc < 3) return value::boolean(false);

		uint8_t* data = nullptr;
		size_t size = 0;

		// Convert numbers first; valueOf could detach the buffer.
		double off = num_arg(in, 3);
		double len = num_arg(in, 4, -1);

		if(!in[2].is_array_buffer() || !in.cx.array_buffer_data(in[2], data, size)) return value::boolean(false);
		if(in.argc <= 4) len = double(size);
		if(!(off >= 0) || !(len >= 0) || off + len > double(size)) return value::boolean(false);

		std::string bytes(reinterpret_cast<const char*>(data) + static_cast<size_t>(off), static_cast<size_t>(len));
		return value::boolean(player->append(int_arg(in, 1, -1), std::move(bytes)));
	}

	// [status, initData]; status 0 appended, 1 needs a key, 2 nothing yet, 3 undecryptable, 4 buffer full.
	// Without bytes, retries those that waited for a key.
	value engine::impl::n_eme_append(const args& in)
	{
		impl* m = self(in.cx);
		int id = media_id(in);
		auto player = m->player_of(id);

		value arr = in.cx.array();

		auto put = [&](int status, const std::string& init)
		{
			in.cx.set_index(arr, 0, in.cx.int32(status));
			in.cx.set_index(arr, 1, init.empty() ? value::null() : in.cx.array_buffer(init));
			return arr;
		};

		if(!player) return put(3, {});

		int sb = int_arg(in, 1, -1);
		int keys_id = int_arg(in, 2, 0);

		std::string bytes;
		if(in.argc > 3)
		{
			uint8_t* data = nullptr;
			size_t size = 0;

			// Convert numbers first; valueOf could detach the buffer.
			double off = num_arg(in, 4);
			double len = num_arg(in, 5);

			if(!in[3].is_array_buffer() || !in.cx.array_buffer_data(in[3], data, size)) return put(3, {});
			if(in.argc <= 5) len = double(size);
			if(!(off >= 0) || !(len >= 0) || off + len > double(size)) return put(3, {});

			bytes.assign(reinterpret_cast<const char*>(data) + static_cast<size_t>(off), static_cast<size_t>(len));
		}

		auto& stream = m->eme_streams[{id, sb}];
		if(!stream) stream = std::make_unique<eme::cenc_stream>();

		auto kit = m->eme_keys.find(keys_id);
		const eme::key_store* keys = kit == m->eme_keys.end() ? nullptr : &kit->second;

		std::string out;
		std::string init;
		eme::key_id missing{};

		switch(stream->feed(std::move(bytes), keys, out, init, missing))
		{
		case eme::cenc_stream::appended:
			return put(player->append(sb, std::move(out)) ? 0 : 4, init);
		case eme::cenc_stream::need_key:
			return put(1, init);
		case eme::cenc_stream::nothing:
			return put(2, init);
		default:
			return put(3, init);
		}
	}

	// emeKeys(keysId, [kid, key, ...]); without the list, drops them all
	value engine::impl::n_eme_keys(const args& in)
	{
		impl* m = self(in.cx);
		int id = int_arg(in, 0, 0);
		if(in.argc < 2 || !in[1].is_array())
		{
			m->eme_keys.erase(id);
			return value();
		}
		// read the array first: its getters could drop this key store
		std::vector<std::pair<eme::key_id, eme::key>> found;

		int64_t len = 0;
		in.cx.to_int64(len, in.cx.get(in[1], "length"));

		for(int64_t i = 0; i + 1 < len; i += 2)
		{
			value k = in.cx.get_index(in[1], uint32_t(i));
			value v = in.cx.get_index(in[1], uint32_t(i + 1));
			if(k.is_exception() || v.is_exception()) break;

			uint8_t* kd = nullptr;
			uint8_t* vd = nullptr;
			size_t ks = 0;
			size_t vs = 0;
			if(!k.is_array_buffer() || !v.is_array_buffer() || !in.cx.array_buffer_data(k, kd, ks) || !in.cx.array_buffer_data(v, vd, vs) ||
			   ks != 16 || vs != 16)
				continue;

			std::pair<eme::key_id, eme::key> kv;
			memcpy(kv.first.data(), kd, 16);
			memcpy(kv.second.data(), vd, 16);
			found.push_back(kv);
		}

		auto& store = m->eme_keys[id];
		for(const auto& kv : found)
			store.keys[kv.first] = kv.second;
		return value();
	}

	value engine::impl::n_eme_abort(const args& in)
	{
		impl* m = self(in.cx);
		auto it = m->eme_streams.find({media_id(in), int_arg(in, 1, -1)});
		if(it != m->eme_streams.end()) it->second->reset();
		return value();
	}

	value engine::impl::n_mse_buffered(const args& in)
	{
		impl* m = self(in.cx);
		auto player = m->player_of(media_id(in));

		value arr = in.cx.array();
		uint32_t i = 0;
		time_ranges(in.cx, player ? player->buffered(int_arg(in, 1, -1)) : std::vector<media_time_range>(), arr, i);
		return arr;
	}

	auto engine::impl::audio_by_id(impl* m, int32_t id) -> impl::audio_ctx*
	{
		auto it = m->audio.find(id);
		return it == m->audio.end() ? nullptr : &it->second;
	}

	auto engine::impl::audio_of(impl* m, const args& in) -> impl::audio_ctx*
	{
		return audio_by_id(m, int_arg(in, 0));
	}

	bool engine::impl::floats_of(const args& in, int index, std::vector<float>& out)
	{
		uint8_t* data = nullptr;
		size_t size = 0;
		if(in.argc <= index || !in[index].is_array_buffer() || !in.cx.array_buffer_data(in[index], data, size)) return false;

		out.assign(reinterpret_cast<const float*>(data), reinterpret_cast<const float*>(data) + size / sizeof(float));
		return true;
	}

	std::string engine::impl::planar(const std::vector<std::vector<float>>& chans)
	{
		std::string s;
		for(const auto& c : chans)
			s.append(reinterpret_cast<const char*>(c.data()), c.size() * sizeof(float));
		return s;
	}

	value engine::impl::n_wa_create(const args& in)
	{
		impl* m = self(in.cx);
		bool offline = in.argc > 0 && in.cx.to_bool(in[0]);
		int32_t channels = int_arg(in, 1, 2);
		double rate = num_arg(in, 3, 0);

		impl::audio_ctx ctx;
		ctx.offline = offline;
		if(!offline && m->doc) ctx.dev = media::audio_open();
		if(!offline) rate = ctx.dev ? ctx.dev->sample_rate() : (rate > 0 ? rate : 48000);
		if(!(rate >= 3000 && rate <= 768000)) return in.cx.throw_range_error("the sample rate is not supported");

		int id = m->next_audio++;
		ctx.g = std::make_shared<webaudio::graph>(rate, std::clamp<int32_t>(channels, 1, webaudio::max_channels), offline);

		std::shared_ptr<net_inbox> inbox = m->inbox;
		auto push = [inbox, id](wa_event what, int node, std::string&& data, double number, bool flag)
		{
			net_event e;
			e.op = id;
			e.kind = net_event::k_audio;
			e.code = static_cast<int>(what);
			e.sb = node;
			e.data = std::move(data);
			e.number = number;
			e.flag = flag;
			inbox->push(std::move(e));
		};

		ctx.g->on_ended = [push](int node)
		{
			push(wa_event::source_ended, node, {}, 0, false);
		};

		ctx.g->on_script = [push](int node, std::vector<std::vector<float>>&& data)
		{
			push(wa_event::script_input, node, planar(data), double(data.size()), false);
		};

		ctx.g->on_audible = [push](bool on)
		{
			push(wa_event::audible_changed, 0, {}, 0, on);
		};

		impl* root = m->root_frame ? m->root_frame : m;
		if(root->audio_muted) ctx.g->set_muted(true);

		double latency = ctx.dev ? ctx.dev->latency() : 0;
		if(ctx.dev)
		{
			struct renderer : html::audio_render
			{
					std::shared_ptr<webaudio::graph> g;

					void render(float* out, int frames, int channels) override { g->render(out, frames, channels); }
			};

			auto r = std::make_shared<renderer>();
			r->g = ctx.g;
			ctx.dev->start(r);
		}

		m->audio[id] = std::move(ctx);

		value arr = in.cx.array();
		in.cx.set_index(arr, 0, in.cx.int32(id));
		in.cx.set_index(arr, 1, in.cx.num(rate));
		in.cx.set_index(arr, 2, in.cx.num(latency));
		return arr;
	}

	value engine::impl::n_wa_call(const args& in)
	{
		impl* m = self(in.cx);
		int32_t ctx_id = int_arg(in, 0);
		auto found = m->audio.find(ctx_id);
		if(found == m->audio.end()) return value();

		// argument conversion can run JS that closes the context; look the record up again
		std::shared_ptr<webaudio::graph> keep = found->second.g;
		webaudio::graph& g = *keep;

		auto rec = [&]() -> impl::audio_ctx*
		{
			auto it = m->audio.find(ctx_id);
			return it == m->audio.end() ? nullptr : &it->second;
		};

		const auto op = static_cast<wa_call>(int_arg(in, 1, -1));
		auto i = [&](int k, int32_t def = 0)
		{
			return int_arg(in, k, def);
		};
		auto d = [&](int k, double def = 0)
		{
			return num_arg(in, k, def);
		};

		switch(op)
		{
		case wa_call::create:
			return in.cx.int32(g.create(webaudio::node_type(i(2)), i(3, 1), i(4, 1), i(5, 2)));
		case wa_call::param:
			g.set_param(i(2), i(3), d(4));
			break;
		case wa_call::automate:
		{
			webaudio::automation e;
			e.kind = webaudio::automation::kind_t(i(4));
			e.time = d(5);
			e.value = d(6);
			e.time_constant = d(7);
			e.duration = d(8);
			if(e.kind == webaudio::automation::value_curve) floats_of(in, 9, e.curve);
			g.automate(i(2), i(3), std::move(e));
			break;
		}
		case wa_call::cancel:
			g.cancel(i(2), i(3), d(4), i(5) != 0);
			break;
		case wa_call::param_value:
		{
			auto s = g.shared(i(2));
			int p = i(3);
			return in.cx.num(s && p >= 0 && p < 8 ? double(s->params[p].load()) : 0);
		}
		case wa_call::prop:
			g.set_prop(i(2), i(3), d(4));
			break;
		case wa_call::connect:
			g.connect(i(2), i(3), i(4), i(5));
			break;
		case wa_call::connect_param:
			g.connect_param(i(2), i(3), i(4), i(5));
			break;
		case wa_call::disconnect:
			g.disconnect(i(2), i(3, -1), i(4), i(5, -1), i(6, -1));
			break;
		case wa_call::start:
			g.start(i(2), d(3), d(4), d(5, -1));
			break;
		case wa_call::stop:
			g.stop(i(2), d(3));
			break;
		case wa_call::release:
			g.release(i(2));
			break;
		case wa_call::time:
			return in.cx.num(g.current_time());
		case wa_call::running:
			g.set_running(i(2) != 0);
			break;
		case wa_call::close:
		{
			if(impl::audio_ctx* a = rec()) a->dev.reset();
			m->audio.erase(ctx_id);
			break;
		}
		case wa_call::buffer:
		{
			int node = i(2);
			int buffer = i(3);
			impl::audio_ctx* a = rec();
			if(!a) break;

			auto it = a->buffers.find(buffer);
			g.set_buffer(node, it == a->buffers.end() ? nullptr : it->second);
			break;
		}
		case wa_call::drop_buffer:
		{
			int buffer = i(2);
			if(impl::audio_ctx* a = rec()) a->buffers.erase(buffer);
			break;
		}
		case wa_call::make_buffer:
		{
			auto data = std::make_shared<webaudio::buffer_data>();
			data->sample_rate = d(2, g.sample_rate());

			if(in.argc > 3 && in[3].is_array())
			{
				value len_v = in.cx.get(in[3], "length");
				int64_t n = 0;
				in.cx.to_int64(n, len_v);

				for(int64_t c = 0; c < std::min<int64_t>(n, webaudio::max_channels); c++)
				{
					value ab = in.cx.get_index(in[3], uint32_t(c));
					uint8_t* p = nullptr;
					size_t size = 0;
					std::vector<float> ch;

					if(ab.is_array_buffer() && in.cx.array_buffer_data(ab, p, size))
						ch.assign(reinterpret_cast<const float*>(p), reinterpret_cast<const float*>(p) + size / sizeof(float));

					data->length = c == 0 ? ch.size() : std::min(data->length, ch.size());
					data->channels.push_back(std::move(ch));
				}
			}

			impl::audio_ctx* a = rec();
			if(data->channels.empty() || !a) return in.cx.int32(0);

			int id = a->next_buffer++;
			a->buffers[id] = data;
			return in.cx.int32(id);
		}
		case wa_call::curve:
		{
			std::vector<float> curve;
			floats_of(in, 3, curve);
			g.set_curve(i(2), std::move(curve));
			break;
		}
		case wa_call::wave:
		{
			std::vector<float> re;
			std::vector<float> im;
			floats_of(in, 3, re);
			floats_of(in, 4, im);
			g.set_periodic_wave(i(2), std::move(re), std::move(im), i(5, 1) != 0);
			break;
		}
		case wa_call::iir:
		{
			std::vector<float> ff;
			std::vector<float> fb;
			floats_of(in, 3, ff);
			floats_of(in, 4, fb);
			g.set_iir(i(2), std::vector<double>(ff.begin(), ff.end()), std::vector<double>(fb.begin(), fb.end()));
			break;
		}
		case wa_call::analyser:
		{
			auto s = g.shared(i(2));
			uint8_t* p = nullptr;
			size_t size = 0;

			// Convert numbers first; valueOf could detach the buffer.
			int32_t kind = i(3);
			size_t fft = size_t(std::clamp<int32_t>(i(5, 2048), 32, 32768));
			double smoothing = std::clamp(d(6, 0.8), 0.0, 1.0);

			if(!s || in.argc < 5 || !in[4].is_array_buffer() || !in.cx.array_buffer_data(in[4], p, size)) break;

			size_t n = size / sizeof(float);
			if(kind == 0) // the wave itself
				webaudio::graph::analyser_time(*s, reinterpret_cast<float*>(p), std::min(n, fft));
			else if(n >= fft / 2)
				webaudio::graph::analyser_frequency(*s, reinterpret_cast<float*>(p), fft, smoothing);
			break;
		}
		case wa_call::reduction:
		{
			auto s = g.shared(i(2));
			return in.cx.num(s ? double(s->reduction.load()) : 0);
		}
		case wa_call::script_output:
		{
			std::vector<std::vector<float>> data;

			if(in.argc > 3 && in[3].is_array())
			{
				value len_v = in.cx.get(in[3], "length");
				int64_t n = 0;
				in.cx.to_int64(n, len_v);
				for(int64_t c = 0; c < std::min<int64_t>(n, webaudio::max_channels); c++)
				{
					value ab = in.cx.get_index(in[3], uint32_t(c));
					uint8_t* p = nullptr;
					size_t size = 0;
					if(ab.is_array_buffer() && in.cx.array_buffer_data(ab, p, size))
						data.emplace_back(reinterpret_cast<const float*>(p), reinterpret_cast<const float*>(p) + size / sizeof(float));
				}
			}

			g.script_output(i(2), std::move(data));
			break;
		}
		case wa_call::render:
		{
			auto graph = keep;
			size_t length = size_t(std::max(0.0, d(2)));
			auto inbox = m->inbox;
			int id = ctx_id;

			m->audio_jobs++;

			std::thread(
				[graph, length, inbox, id]
				{
					net_event e;
					e.op = id;
					e.kind = net_event::k_audio;
					e.code = static_cast<int>(wa_event::offline_done);
					// the length comes from the page
					try
					{
						std::vector<std::vector<float>> out;
						graph->render_offline(length, out);
						e.number = double(out.size());
						e.data = planar(out);
					}
					catch(const std::bad_alloc&)
					{
						e.number = 0;
						e.data.clear();
					}
					catch(const std::length_error&)
					{
						e.number = 0;
						e.data.clear();
					}

					inbox->push(std::move(e));
				})
				.detach();
			break;
		}
		}
		return value();
	}

	value engine::impl::n_wa_decode(const args& in)
	{
		impl* m = self(in.cx);
		uint8_t* data = nullptr;
		size_t size = 0;

		// Convert numbers first; valueOf could detach the buffer.
		double rate = num_arg(in, 1, 48000);
		if(in.argc < 1 || !in[0].is_array_buffer() || !in.cx.array_buffer_data(in[0], data, size) || !m->doc) return in.cx.int32(0);

		int job = m->next_audio++;
		std::string bytes(reinterpret_cast<const char*>(data), size);
		auto inbox = m->inbox;
		m->audio_jobs++;

		// the decoder is stateless, so any thread may call it
		std::thread(
			[bytes = std::move(bytes), rate, inbox, job]
			{
				net_event e;
				e.op = job;
				e.kind = net_event::k_audio;
				e.code = static_cast<int>(wa_event::decoded);

				webaudio::buffer_data b;
				std::string error;
				double file_rate = 0;
				bool ok = false;

				try
				{
					ok = media::audio_decode(bytes, file_rate, b.channels, error);
				}
				catch(...)
				{
					ok = false;
				}

				try
				{
					if(ok && file_rate > 0)
					{
						b.sample_rate = file_rate;
						b.length = b.channels.empty() ? 0 : b.channels[0].size();
						webaudio::resample(b, rate);
						e.number = double(b.channels.size());
						e.data = planar(b.channels);
					}
					else
					{
						e.text = error.empty() ? "Unable to decode audio data" : error;
					}
				}
				catch(...)
				{
					e.number = 0;
					e.data.clear();
					e.text = "Unable to decode audio data";
				}

				inbox->push(std::move(e));
			})
			.detach();

		return in.cx.int32(job);
	}

	value engine::impl::n_wa_biquad_response(const args& in)
	{
		uint8_t* f = nullptr;
		uint8_t* mg = nullptr;
		uint8_t* ph = nullptr;
		size_t fs = 0;
		size_t ms = 0;
		size_t ps = 0;

		if(in.argc < 9) return value();

		// Convert numbers first; valueOf could detach the buffers.
		int32_t type = int_arg(in, 1);
		double rate = num_arg(in, 0, 48000);
		double freq = num_arg(in, 2);
		double detune = num_arg(in, 3);
		double q = num_arg(in, 4);
		double gain = num_arg(in, 5);

		if(!in[6].is_array_buffer() || !in[7].is_array_buffer() || !in[8].is_array_buffer() || !in.cx.array_buffer_data(in[6], f, fs) ||
		   !in.cx.array_buffer_data(in[7], mg, ms) || !in.cx.array_buffer_data(in[8], ph, ps))
			return value();

		size_t n = std::min({fs, ms, ps}) / sizeof(float);
		webaudio::graph::biquad_response(type, rate, freq, detune, q, gain, reinterpret_cast<const float*>(f), reinterpret_cast<float*>(mg),
		                                 reinterpret_cast<float*>(ph), n);
		return value();
	}
} // namespace yurba::html::js
