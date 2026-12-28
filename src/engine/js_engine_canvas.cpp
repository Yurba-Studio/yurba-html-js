#include "js_engine_impl.h"
#include "js_codes.h"

namespace yurba::html::js
{
#include "webgl_gen.inc"
#define GLF(name) gl_fns()[GLI_##name]

	namespace
	{
		constexpr uint32_t GL_MAP_READ_BIT = 0x0001;
		constexpr uint32_t GL_INVALID_VALUE = 0x0501;
		constexpr uint32_t GL_INVALID_OPERATION = 0x0502;
		constexpr uint32_t GL_UNPACK_ROW_LENGTH = 0x0CF2;
		constexpr uint32_t GL_UNPACK_SKIP_ROWS = 0x0CF3;
		constexpr uint32_t GL_UNPACK_SKIP_PIXELS = 0x0CF4;
		constexpr uint32_t GL_UNPACK_ALIGNMENT = 0x0CF5;
		constexpr uint32_t GL_BYTE = 0x1400;
		constexpr uint32_t GL_UNSIGNED_BYTE = 0x1401;
		constexpr uint32_t GL_SHORT = 0x1402;
		constexpr uint32_t GL_UNSIGNED_SHORT = 0x1403;
		constexpr uint32_t GL_INT = 0x1404;
		constexpr uint32_t GL_UNSIGNED_INT = 0x1405;
		constexpr uint32_t GL_FLOAT = 0x1406;
		constexpr uint32_t GL_HALF_FLOAT = 0x140B;
		constexpr uint32_t GL_COLOR = 0x1800;
		constexpr uint32_t GL_DEPTH_COMPONENT = 0x1902;
		constexpr uint32_t GL_RED = 0x1903;
		constexpr uint32_t GL_ALPHA = 0x1906;
		constexpr uint32_t GL_RGB = 0x1907;
		constexpr uint32_t GL_RGBA = 0x1908;
		constexpr uint32_t GL_LUMINANCE = 0x1909;
		constexpr uint32_t GL_LUMINANCE_ALPHA = 0x190A;
		constexpr uint32_t GL_EXTENSIONS = 0x1F03;
		constexpr uint32_t GL_UNSIGNED_SHORT_4_4_4_4 = 0x8033;
		constexpr uint32_t GL_UNSIGNED_SHORT_5_5_5_1 = 0x8034;
		constexpr uint32_t GL_UNPACK_SKIP_IMAGES = 0x806D;
		constexpr uint32_t GL_UNPACK_IMAGE_HEIGHT = 0x806E;
		constexpr uint32_t GL_BGRA_EXT = 0x80E1;
		constexpr uint32_t GL_RG = 0x8227;
		constexpr uint32_t GL_RG_INTEGER = 0x8228;
		constexpr uint32_t GL_UNSIGNED_SHORT_5_6_5 = 0x8363;
		constexpr uint32_t GL_UNSIGNED_INT_2_10_10_10_REV = 0x8368;
		constexpr uint32_t GL_DEPTH_STENCIL = 0x84F9;
		constexpr uint32_t GL_UNSIGNED_INT_24_8 = 0x84FA;
		constexpr uint32_t GL_PIXEL_UNPACK_BUFFER = 0x88EC;
		constexpr uint32_t GL_PIXEL_PACK_BUFFER_BINDING = 0x88ED;
		constexpr uint32_t GL_PIXEL_UNPACK_BUFFER_BINDING = 0x88EF;
		constexpr uint32_t GL_UNIFORM_BLOCK_NAME_LENGTH = 0x8A41;
		constexpr uint32_t GL_INFO_LOG_LENGTH = 0x8B84;
		constexpr uint32_t GL_ACTIVE_UNIFORM_MAX_LENGTH = 0x8B87;
		constexpr uint32_t GL_ACTIVE_ATTRIBUTE_MAX_LENGTH = 0x8B8A;
		constexpr uint32_t GL_UNSIGNED_INT_10F_11F_11F_REV = 0x8C3B;
		constexpr uint32_t GL_UNSIGNED_INT_5_9_9_9_REV = 0x8C3E;
		constexpr uint32_t GL_SRGB = 0x8C40;
		constexpr uint32_t GL_SRGB_ALPHA_EXT = 0x8C42;
		constexpr uint32_t GL_TRANSFORM_FEEDBACK_VARYING_MAX_LENGTH = 0x8C76;
		constexpr uint32_t GL_DRAW_FRAMEBUFFER = 0x8CA9;
		constexpr uint32_t GL_FRAMEBUFFER = 0x8D40;
		constexpr uint32_t GL_HALF_FLOAT_OES = 0x8D61;
		constexpr uint32_t GL_RED_INTEGER = 0x8D94;
		constexpr uint32_t GL_RGB_INTEGER = 0x8D98;
		constexpr uint32_t GL_RGBA_INTEGER = 0x8D99;
		constexpr uint32_t GL_FLOAT_32_UNSIGNED_INT_24_8_REV = 0x8DAD;
		constexpr uint32_t GL_WAIT_FAILED = 0x911D;
		constexpr uint32_t GL_TRANSLATED_SHADER_SOURCE_LENGTH_ANGLE = 0x93A0;
	} // namespace

	// tight unpack state for one upload, restored afterwards
	struct engine::impl::unpack_guard
	{
			static constexpr uint32_t names[5] = {GL_UNPACK_ROW_LENGTH, GL_UNPACK_IMAGE_HEIGHT, GL_UNPACK_SKIP_PIXELS, GL_UNPACK_SKIP_ROWS,
			                                      GL_UNPACK_SKIP_IMAGES};
			int32_t saved[7] = {4, 0, 0, 0, 0, 0, 0};
			bool es3;

			unpack_guard(bool webgl2) : es3(webgl2)
			{
				auto get = reinterpret_cast<void(WINAPI*)(uint32_t, int32_t*)>(GLF(GetIntegerv));
				auto set = reinterpret_cast<void(WINAPI*)(uint32_t, int32_t)>(GLF(PixelStorei));

				get(GL_UNPACK_ALIGNMENT, &saved[0]);
				set(GL_UNPACK_ALIGNMENT, 1);
				if(!es3) return;

				for(int i = 0; i < 5; i++)
				{
					get(names[i], &saved[i + 1]);
					if(saved[i + 1]) set(names[i], 0);
				}

				get(GL_PIXEL_UNPACK_BUFFER_BINDING, &saved[6]);
				if(saved[6]) reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t)>(GLF(BindBuffer))(GL_PIXEL_UNPACK_BUFFER, 0);
			}

			~unpack_guard()
			{
				auto set = reinterpret_cast<void(WINAPI*)(uint32_t, int32_t)>(GLF(PixelStorei));
				set(GL_UNPACK_ALIGNMENT, saved[0]);
				if(!es3) return;

				for(int i = 0; i < 5; i++)
				{
					if(saved[i + 1]) set(names[i], saved[i + 1]);
				}

				if(saved[6])
					reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t)>(GLF(BindBuffer))(GL_PIXEL_UNPACK_BUFFER, (uint32_t) saved[6]);
			}
	};

	el_control* engine::impl::control_of(const element::ptr& el)
	{
		return dynamic_cast<el_control*>(el.get());
	}

	// Enter in a text field: its change event is due when the value changed since the focus (HTML implicit submission)
	value engine::impl::n_control_commit(const args& in)
	{
		NODE_ARG(el, 0);
		el_control* ctl = control_of(el);
		if(!ctl || !ctl->is_text_field() || !ctl->take_change()) return in.cx.boolean(false);

		ctl->mark_user_changed();
		return in.cx.boolean(true);
	}

	el_canvas* engine::impl::canvas_of(const element::ptr& el)
	{
		return dynamic_cast<el_canvas*>(el.get());
	}

	value engine::impl::n_canvas_create(const args& in)
	{
		impl* m = self(in.cx);
		m->flush_canvas_ops();

		NODE_ARG(el, 0);

		int32_t width = 300;
		int32_t height = 150;
		if(in.argc > 1) in.cx.to_int32(width, in[1]);
		if(in.argc > 2) in.cx.to_int32(height, in[2]);

		el_canvas* cv = canvas_of(el);
		if(!cv) return value::null();

		document_container* container = m->doc->container();
		if(cv->canvas())
		{
			container->canvas_destroy(cv->canvas());
			m->root_frame->tainted_canvases.erase({container, cv->canvas()});
		}

		// a page with canvases may ask for WebGL next (YouTube does, seconds later)
		webgl::prewarm();
		uint_ptr id = container->canvas_create(width, height);
		cv->set_canvas(id);

		if(m->canvas_elements.size() >= 256) std::erase_if(m->canvas_elements, [](const auto& c) { return c.second.expired(); });
		m->canvas_elements[id] = el;

		m->changed(false);
		return in.cx.int64(static_cast<int64_t>(id));
	}

	static bool paints(canvas_op_code op)
	{
		switch(op)
		{
		case canvas_op_fill:
		case canvas_op_stroke:
		case canvas_op_fill_rect:
		case canvas_op_stroke_rect:
		case canvas_op_clear_rect:
		case canvas_op_fill_text:
		case canvas_op_stroke_text:
		case canvas_op_draw_image:
		case canvas_op_draw_canvas:
		case canvas_op_draw_media:
		case canvas_op_clear:
		case canvas_op_set_opaque:
			return true;
		default:
			return false;
		}
	}

	// an element's picture changed: its box is painted again. A bitmap without an element is not on the page.
	void engine::impl::canvas_drawn(uint_ptr id)
	{
		auto it = canvas_elements.find(id);
		if(it == canvas_elements.end()) return;

		element::ptr el = it->second.lock();
		el_canvas* cv = el ? canvas_of(el) : nullptr;
		if(!cv || cv->canvas() != id)
		{
			canvas_elements.erase(it);
			return;
		}

		// in another document, or in a foreignObject: drawn with the SVG, not as a box
		if(el->get_document() != doc || svg_of(el))
		{
			changed(false);
			return;
		}

		if(el->get_render_item()) doc->repaint_element(el);
		changed_paint = true;
	}

	// false: nothing to draw
	bool engine::impl::run_canvas_op(uint_ptr id, canvas_call& call)
	{
		call.doc = doc.get();

		// Taint checks live here so scripts can't bypass them.
		if(call.op == canvas_op_draw_image || (call.op == canvas_op_create_pattern && !call.text.empty()))
		{
			if(!image_clean(call.text)) taint_canvas(id);
		}

		if(call.op == canvas_op_create_pattern && call.text.empty() && call.count > 2)
		{
			if(!(call.num[2] >= 1 && call.num[2] < 9007199254740992.0)) call.num[2] = 0;
			if(canvas_tainted(static_cast<uint_ptr>(call.num[2]))) taint_canvas(id);
		}

		// held while its frame is drawn
		std::shared_ptr<html::media_player> media;
		if(call.op == canvas_op_draw_media)
		{
			media_rec* r = call.count > 0 ? media_of(int(call.num[0])) : nullptr;
			media = r ? r->player.lock() : nullptr;
			if(!media || r->stale) return false;

			if(r->tainted) taint_canvas(id);
			call.media = media.get();
		}
		else if(call.op == canvas_op_draw_canvas && call.count > 0)
		{
			if(!(call.num[0] >= 1 && call.num[0] < 9007199254740992.0)) call.num[0] = 0;
			if(canvas_tainted(static_cast<uint_ptr>(call.num[0]))) taint_canvas(id);
		}

		doc->container()->canvas_op(id, call);
		return true;
	}

	namespace
	{
		struct canvas_batch_scope
		{
				document_container* container;

				explicit canvas_batch_scope(document_container* c) : container(c) { container->canvas_batch(true); }

				~canvas_batch_scope() { container->canvas_batch(false); }

				canvas_batch_scope(const canvas_batch_scope&) = delete;
				canvas_batch_scope& operator=(const canvas_batch_scope&) = delete;
		};
	} // namespace

	// The calls dom/03-canvas.js wrote into its buffer: [next free index], then for each its canvas, operation, count of
	// numbers, index of its text (-1: none) and the numbers.
	void engine::impl::run_canvas_batch()
	{
		if(canvas_batch.empty() || !alive() || !doc) return;

		jsb::scope entered = enter();
		context c = cx();

		uint8_t* bytes = nullptr;
		size_t size = 0;
		if(!c.array_buffer_data(canvas_batch.get(c), bytes, size) || !bytes || size < sizeof(double)) return;

		auto* data = reinterpret_cast<double*>(bytes);
		if(!(data[0] > 1)) return;

		constexpr size_t k_head = 4;
		const size_t end = std::min(static_cast<size_t>(data[0]), size / sizeof(double));
		data[0] = 1;

		value texts = canvas_texts.get(c);
		std::vector<uint_ptr> drawn;

		// out of memory: the rest is not drawn, and there is no script to tell
		try
		{
			const canvas_batch_scope batch(doc->container());
			for(size_t at = 1; at + k_head <= end;)
			{
				const double* n = data + at;
				canvas_call call;
				const auto id = static_cast<uint_ptr>(n[0]);
				call.op = static_cast<canvas_op_code>(static_cast<int>(n[1]));
				call.count = static_cast<int>(n[2]);
				if(call.count < 0 || call.count > static_cast<int>(std::size(call.num)) || at + k_head + call.count > end) break;

				std::copy_n(n + k_head, call.count, call.num);
				if(n[3] >= 0) call.text = c.to_string(c.get_index(texts, static_cast<uint32_t>(n[3])));
				at += k_head + call.count;

				if(run_canvas_op(id, call) && paints(call.op) && std::find(drawn.begin(), drawn.end(), id) == drawn.end())
					drawn.push_back(id);
			}
		}
		catch(const std::bad_alloc&)
		{
		}
		catch(const std::length_error&)
		{
		}

		if(texts.is_object()) c.set(texts, "length", c.int32(0));
		for(uint_ptr id : drawn)
			canvas_drawn(id);
	}

	// Before anything looks at a canvas, and at the end of a task. The frames of a tab may draw from each other's.
	void engine::impl::flush_canvas_ops()
	{
		run_canvas_batch();
		if(!root_frame) return;

		each_frame(root_frame,
		           [this](impl* f)
		           {
					   if(f != this) f->run_canvas_batch();
				   });
	}

	// canvasFlush(buffer, texts): takes the buffer and runs what is in it
	value engine::impl::n_canvas_flush(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 2 || !in[0].is_array_buffer() || !in[1].is_array()) return value();

		m->canvas_batch.reset(in.cx, in[0]);
		m->canvas_texts.reset(in.cx, in[1]);
		m->flush_canvas_ops();
		return value();
	}

	// canvasOp(handle, op, numbers, text, pathBuffer)
	value engine::impl::n_canvas_op(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 2) return value();

		m->flush_canvas_ops();

		int64_t id = 0;
		int32_t op = 0;
		in.cx.to_int64(id, in[0]);
		in.cx.to_int32(op, in[1]);

		canvas_call call;
		call.op = static_cast<canvas_op_code>(op);

		if(in.argc > 2 && in[2].is_array()) call.count = in.cx.numbers(in[2], call.num, static_cast<int>(std::size(call.num)));

		if(in.argc > 3) call.text = in.cx.to_string(in[3]);
		if(in.argc > 4 && in[4].is_array_buffer())
		{
			size_t length = 0;
			uint8_t* data = nullptr;
			if(in.cx.array_buffer_data(in[4], data, length) && data && length >= sizeof(double))
			{
				call.data.resize(length / sizeof(double));
				memcpy(call.data.data(), data, call.data.size() * sizeof(double));
			}
		}

		if(m->run_canvas_op(static_cast<uint_ptr>(id), call) && paints(call.op)) m->canvas_drawn(static_cast<uint_ptr>(id));
		return value();
	}

	// null = not possible, false = not origin-clean
	value engine::impl::n_canvas_encode(const args& in)
	{
		impl* m = self(in.cx);
		m->flush_canvas_ops();

		int64_t id = 0;
		if(in.argc > 0) in.cx.to_int64(id, in[0]);
		if(m->canvas_tainted(static_cast<uint_ptr>(id))) return value::boolean(false);

		std::string type = in.argc > 1 && in[1].is_string() ? in.cx.to_string(in[1]) : std::string("image/png");
		double q = num_arg(in, 2, 0.92);

		std::string out;
		if(!m->doc || !m->doc->container()->canvas_encode(static_cast<uint_ptr>(id), type, q, out)) return value::null();

		return in.cx.array_buffer(out);
	}

	value engine::impl::n_canvas_detached(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc) return in.cx.int32(0);

		int32_t w = 300;
		int32_t h = 150;
		if(in.argc > 0) in.cx.to_int32(w, in[0]);
		if(in.argc > 1) in.cx.to_int32(h, in[1]);

		if(w < 0 || h < 0 || int64_t(w) * h > int64_t(16384) * 16384) return in.cx.int32(0);

		uint_ptr id = m->doc->container()->canvas_create(std::max(1, w), std::max(1, h));
		if(id) m->detached_canvases.insert(id);

		return in.cx.int64(static_cast<int64_t>(id));
	}

	// (ArrayBuffer, MIME type) -> [canvas, width, height] of the decoded picture, or null
	value engine::impl::n_canvas_decode(const args& in)
	{
		impl* m = self(in.cx);

		size_t length = 0;
		uint8_t* data = nullptr;
		if(!m->doc || in.argc < 1 || !in[0].is_array_buffer() || !in.cx.array_buffer_data(in[0], data, length) || !data)
			return value::null();

		std::string type = in.argc > 1 && in[1].is_string() ? in.cx.to_string(in[1]) : std::string();
		int w = 0;
		int h = 0;
		uint_ptr id = m->doc->container()->canvas_decode(std::string(reinterpret_cast<const char*>(data), length), type, w, h);
		if(!id) return value::null();

		m->detached_canvases.insert(id);

		value arr = in.cx.array();
		in.cx.set_index(arr, 0, in.cx.int64(static_cast<int64_t>(id)));
		in.cx.set_index(arr, 1, in.cx.int32(w));
		in.cx.set_index(arr, 2, in.cx.int32(h));
		return arr;
	}

	value engine::impl::n_canvas_free(const args& in)
	{
		impl* m = self(in.cx);
		m->flush_canvas_ops();

		int64_t id = 0;
		if(in.argc > 0) in.cx.to_int64(id, in[0]);

		if(m->doc && m->detached_canvases.erase(static_cast<uint_ptr>(id)))
		{
			m->root_frame->tainted_canvases.erase({m->doc->container(), static_cast<uint_ptr>(id)});
			m->doc->container()->canvas_destroy(static_cast<uint_ptr>(id));
		}

		return value();
	}

	value engine::impl::n_canvas_image_clean(const args& in)
	{
		return value::boolean(in.argc > 0 && self(in.cx)->image_clean(in.cx.to_string(in[0])));
	}

	value engine::impl::n_canvas_tainted(const args& in)
	{
		self(in.cx)->flush_canvas_ops();

		int64_t id = 0;
		if(in.argc > 0) in.cx.to_int64(id, in[0]);

		return in.cx.boolean(self(in.cx)->canvas_tainted(static_cast<uint_ptr>(id)));
	}

	value engine::impl::n_canvas_taint(const args& in)
	{
		self(in.cx)->flush_canvas_ops();

		int64_t id = 0;
		if(in.argc > 0) in.cx.to_int64(id, in[0]);
		self(in.cx)->taint_canvas(static_cast<uint_ptr>(id));
		return value();
	}

	// what the canvas ids of this document belong to, 0 once it is gone; documents may share it
	value engine::impl::n_canvas_place(const args& in)
	{
		impl* m = self(in.cx);
		return in.cx.int64(m->doc ? reinterpret_cast<int64_t>(m->doc->container()) : 0);
	}

	// premultiplied BGRA; false = not origin-clean
	value engine::impl::n_canvas_read(const args& in)
	{
		impl* m = self(in.cx);
		m->flush_canvas_ops();

		if(in.argc < 5) return value::null();

		int64_t id = 0;
		int32_t x = 0;
		int32_t y = 0;
		int32_t width = 0;
		int32_t height = 0;

		in.cx.to_int64(id, in[0]);
		in.cx.to_int32(x, in[1]);
		in.cx.to_int32(y, in[2]);
		in.cx.to_int32(width, in[3]);
		in.cx.to_int32(height, in[4]);

		if(m->canvas_tainted(static_cast<uint_ptr>(id))) return value::boolean(false); // not origin-clean: SecurityError

		std::vector<unsigned char> pixels;
		if(!m->doc->container()->canvas_read(static_cast<uint_ptr>(id), x, y, width, height, pixels))
		{
			return value::null();
		}

		return in.cx.array_buffer(pixels.data(), pixels.size());
	}

	value engine::impl::n_canvas_write(const args& in)
	{
		impl* m = self(in.cx);
		m->flush_canvas_ops();

		if(in.argc < 6) return value::boolean(false);

		int64_t id = 0;
		int32_t x = 0;
		int32_t y = 0;
		int32_t width = 0;
		int32_t height = 0;

		in.cx.to_int64(id, in[0]);
		in.cx.to_int32(x, in[1]);
		in.cx.to_int32(y, in[2]);
		in.cx.to_int32(width, in[3]);
		in.cx.to_int32(height, in[4]);

		size_t length = 0;
		uint8_t* data = nullptr;
		value buf = in[5];

		if(!buf.is_array_buffer() || !in.cx.array_buffer_data(buf, data, length)) return value::boolean(false);
		if(!data || width <= 0 || height <= 0 || length < static_cast<size_t>(width) * height * 4) return value::boolean(false);

		bool ok = m->doc->container()->canvas_write(static_cast<uint_ptr>(id), x, y, width, height, data);
		m->canvas_drawn(static_cast<uint_ptr>(id));
		return ok ? value::boolean(true) : value::boolean(false);
	}

	int engine::impl::media_id(const args& in, int index)
	{
		int32_t id = 0;
		if(in.argc > index) in.cx.to_int32(id, in[index]);
		return id;
	}

	int32_t engine::impl::int_arg(const args& in, int index, int32_t def)
	{
		int32_t v = def;
		if(in.argc > index) in.cx.to_int32(v, in[index]);
		return v;
	}

	double engine::impl::num_arg(const args& in, int index, double def)
	{
		return in.argc > index ? in.cx.to_number(in[index], def) : def;
	}

	auto engine::impl::webgl_of(impl* m, const args& in) -> gl_use
	{
		int32_t id = in.argc > 0 ? in.cx.to_int32(in[0]) : 0;
		auto it = m->webgl.find(id);
		if(it == m->webgl.end() || !it->second.ctx || !it->second.ctx->make_current()) return {};

		return gl_use(&it->second);
	}

	void engine::impl::flush_webgl()
	{
		if(webgl.empty() || !doc) return;

		std::vector<uint8_t> pixels;
		for(auto& w : webgl)
		{
			webgl_rec& r = w.second;
			if(!r.ctx || !r.ctx->dirty()) continue;

			// a transferred OffscreenCanvas (in a worker): the frame goes to the page's element after the task
			if(r.offscreen)
			{
				if(!r.link || !r.bitmap || !r.ctx->present(pixels)) continue;
				doc->container()->canvas_write(r.bitmap, 0, 0, r.ctx->width(), r.ctx->height(), pixels.data());
				push_canvas_commit(r.link, r.bitmap, r.ctx->width(), r.ctx->height(), &pixels);
				continue;
			}

			auto el = r.el.lock();
			if(!el || !r.bitmap) continue;
			// not visible: stays dirty until shown
			if(!el->get_render_item()) continue;

			// virtual time: at most 10 slow readbacks per virtual second, plus the last frame
			const double t = now();
			const bool read = !frozen || rafs.empty() || t - r.last_read >= 100;

			if(!r.ctx->present(pixels, read)) continue;
			if(!read) continue;

			r.last_read = t;
			doc->container()->canvas_write(r.bitmap, 0, 0, r.ctx->width(), r.ctx->height(), pixels.data());
			doc->repaint_element(el);
			changed_paint = true;
		}
	}

	// the canvases lost their pictures (engine::canvases_lost): the contexts, in this process, still have theirs
	void engine::impl::renew_webgl()
	{
		std::vector<uint8_t> pixels;
		for(auto& w : webgl)
		{
			webgl_rec& r = w.second;
			if(!r.ctx || !r.bitmap) continue;

			doc->container()->canvas_renew(r.bitmap);
			if(!r.ctx->last_frame(pixels)) continue;

			doc->container()->canvas_write(r.bitmap, 0, 0, r.ctx->width(), r.ctx->height(), pixels.data());
			if(auto el = r.el.lock()) doc->repaint_element(el);
			if(r.link) push_canvas_commit(r.link, r.bitmap, r.ctx->width(), r.ctx->height(), &pixels);
			changed_paint = true;
		}
	}

	// glCreate(canvas, width, height, flags): canvas is a <canvas>, or for an OffscreenCanvas the link id of the
	// element it was transferred from (0 if none)
	// flags: 1 alpha, 2 depth, 4 stencil, 8 antialias, 16 premultiplied, 32 preserve, 64 WebGL 2
	value engine::impl::n_gl_create(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc) return in.cx.str("no document");

		const bool offscreen = in.argc > 0 && in[0].is_number();
		element::ptr el = offscreen || in.argc < 1 ? nullptr : arg_node(in.cx, in[0]);
		el_canvas* cv = el ? canvas_of(el) : nullptr;
		if(!cv && !offscreen) return in.cx.str("not a canvas");

		int32_t w = int_arg(in, 1, 300);
		int32_t h = int_arg(in, 2, 150);
		int32_t flags = int_arg(in, 3, 0);

		webgl::attributes a;
		a.alpha = (flags & 1) != 0;
		a.depth = (flags & 2) != 0;
		a.stencil = (flags & 4) != 0;
		a.antialias = (flags & 8) != 0;
		a.premultiplied = (flags & 16) != 0;
		a.preserve = (flags & 32) != 0;
		a.webgl2 = (flags & 64) != 0;

		std::string error;
		auto ctx = webgl::context::create(w, h, a, error);
		if(!ctx) return in.cx.str(error);

		document_container* container = m->doc->container();
		if(cv && cv->canvas())
		{
			container->canvas_destroy(cv->canvas());
			m->root_frame->tainted_canvases.erase({container, cv->canvas()});
		}

		uint_ptr bitmap = container->canvas_create(std::max(1, ctx->width()), std::max(1, ctx->height()));
		if(cv) cv->set_canvas(bitmap);

		int id = m->next_webgl++;
		auto& r = m->webgl[id];
		r.ctx = std::move(ctx);
		r.el = el;
		r.bitmap = bitmap;
		r.offscreen = offscreen;
		r.link = offscreen ? int_of<uint64_t>(num_arg(in, 0)) : 0;
		m->changed(false);

		value ret = in.cx.array();
		in.cx.set_index(ret, 0, in.cx.int32(id));
		in.cx.set_index(ret, 1, in.cx.int32(r.ctx->width()));
		in.cx.set_index(ret, 2, in.cx.int32(r.ctx->height()));
		in.cx.set_index(ret, 3, in.cx.int64((int64_t) bitmap));
		return ret;
	}

	value engine::impl::n_gl_resize(const args& in)
	{
		impl* m = self(in.cx);
		gl_use r = webgl_of(m, in);
		if(!r) return value();

		r->ctx->resize(int_arg(in, 1), int_arg(in, 2));
		if(r->offscreen)
		{
			document_container* container = m->doc->container();
			if(r->bitmap) container->canvas_destroy(r->bitmap);
			r->bitmap = container->canvas_create(std::max(1, r->ctx->width()), std::max(1, r->ctx->height()));
		}
		else if(auto el = r->el.lock())
		{
			if(el_canvas* cv = canvas_of(el))
			{
				document_container* container = m->doc->container();
				if(cv->canvas()) container->canvas_destroy(cv->canvas());
				r->bitmap = container->canvas_create(std::max(1, r->ctx->width()), std::max(1, r->ctx->height()));
				cv->set_canvas(r->bitmap);
			}
		}

		r->ctx->set_dirty();
		m->changed(false);

		value ret = in.cx.array();
		in.cx.set_index(ret, 0, in.cx.int32(r->ctx->width()));
		in.cx.set_index(ret, 1, in.cx.int32(r->ctx->height()));
		in.cx.set_index(ret, 2, in.cx.int64((int64_t) r->bitmap));
		return ret;
	}

	value engine::impl::n_gl(const args& in)
	{
		impl* m = self(in.cx);
		gl_use r = webgl_of(m, in);
		if(!r) return value();

		bool draws = false;
		value ret = webgl_dispatch(in, gl_fns(), int_arg(in, 1), draws);
		if(draws && r->draw_fb == 0) r->ctx->set_dirty();

		return ret;
	}

	value engine::impl::n_gl_error(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		return in.cx.int32(r ? (int32_t) r->ctx->get_error() : 0);
	}

	value engine::impl::n_gl_synth(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(r) r->ctx->synthesize_error((unsigned) int_arg(in, 1));
		return value();
	}

	value engine::impl::n_gl_ext(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r || in.argc < 2) return value::boolean(false);

		return value::boolean(r->ctx->request_extension(in.cx.to_string(in[1]).c_str()));
	}

	value engine::impl::n_gl_exts(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return in.cx.str("");

		auto get_string = reinterpret_cast<const char*(WINAPI*) (uint32_t)>(GLF(GetString));
		const char* e = get_string ? get_string(GL_EXTENSIONS) : nullptr;
		return in.cx.str(std::string(e ? e : "") + " " + r->ctx->requestable());
	}

	value engine::impl::n_gl_bind_fb(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value();

		uint32_t target = (uint32_t) int_arg(in, 1);
		uint32_t name = (uint32_t) int_arg(in, 2);

		auto f = reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t)>(GLF(BindFramebuffer));
		f(target, name);

		// FRAMEBUFFER and DRAW_FRAMEBUFFER set the draw target
		if(target == GL_FRAMEBUFFER || target == GL_DRAW_FRAMEBUFFER) r->draw_fb = name;
		return value();
	}

	// (context, gl_obj_op, function, name or argument)
	value engine::impl::n_gl_obj(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value();

		const auto op = static_cast<gl_obj_op>(int_arg(in, 1));
		int32_t fn = int_arg(in, 2);
		uint32_t a = (uint32_t) (int64_t) num_arg(in, 3);

		void* p = gl_fn_checked(fn);
		if(!p) return value();

		switch(op)
		{
		case gl_obj_op::gen:
		{
			uint32_t n = 0;
			reinterpret_cast<void(WINAPI*)(int32_t, uint32_t*)>(p)(1, &n);
			return in.cx.num(n);
		}
		case gl_obj_op::del:
			reinterpret_cast<void(WINAPI*)(int32_t, const uint32_t*)>(p)(1, &a);
			return value();
		case gl_obj_op::is:
			return value::boolean(reinterpret_cast<unsigned char(WINAPI*)(uint32_t)>(p)(a) != 0);
		case gl_obj_op::call:
			return in.cx.num((double) reinterpret_cast<uint32_t(WINAPI*)(uint32_t)>(p)(a));
		case gl_obj_op::call_no_arg:
			return in.cx.num((double) reinterpret_cast<uint32_t(WINAPI*)()>(p)());
		}
		return value();
	}

	value engine::impl::n_gl_shader_source(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r || in.argc < 3) return value();

		std::string text = in.cx.to_string(in[2]);
		const char* s = text.c_str();
		int32_t len = (int32_t) text.size();

		reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, const char* const*, const int32_t*)>(GLF(ShaderSource))((uint32_t) int_arg(in, 1),
		                                                                                                          1, &s, &len);
		return value();
	}

	value engine::impl::n_gl_log(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value::null();

		const auto kind = static_cast<gl_log_kind>(int_arg(in, 1));
		uint32_t name = (uint32_t) int_arg(in, 2);

		auto getiv = reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t, int32_t*)>(kind == gl_log_kind::program ? GLF(GetProgramiv)
		                                                                                                        : GLF(GetShaderiv));

		int32_t len = 0;
		getiv(name, kind == gl_log_kind::translated_shader ? GL_TRANSLATED_SHADER_SOURCE_LENGTH_ANGLE : GL_INFO_LOG_LENGTH, &len);
		if(len <= 0) return in.cx.str("");

		std::string out(size_t(len), '\0');
		int32_t got = 0;

		void* f = kind == gl_log_kind::shader    ? GLF(GetShaderInfoLog)
		          : kind == gl_log_kind::program ? GLF(GetProgramInfoLog)
		                                         : GLF(GetTranslatedShaderSourceANGLE);
		if(!f) return in.cx.str("");

		reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, int32_t*, char*)>(f)(name, len, &got, out.data());
		out.resize(size_t(std::max(0, std::min(got, len))));
		return in.cx.str(out);
	}

	value engine::impl::n_gl_loc(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r || in.argc < 4) return in.cx.int32(-1);

		const auto kind = static_cast<gl_loc_kind>(int_arg(in, 1));
		uint32_t prog = (uint32_t) int_arg(in, 2);
		std::string name = in.cx.to_string(in[3]);

		void* f = kind == gl_loc_kind::attrib      ? GLF(GetAttribLocation)
		          : kind == gl_loc_kind::uniform   ? GLF(GetUniformLocation)
		          : kind == gl_loc_kind::frag_data ? GLF(GetFragDataLocation)
		                                           : GLF(GetUniformBlockIndex);
		if(!f) return in.cx.int32(-1);

		if(kind == gl_loc_kind::uniform_block)
			return in.cx.num((double) reinterpret_cast<uint32_t(WINAPI*)(uint32_t, const char*)>(f)(prog, name.c_str()));
		return in.cx.int32(reinterpret_cast<int32_t(WINAPI*)(uint32_t, const char*)>(f)(prog, name.c_str()));
	}

	value engine::impl::n_gl_bind_attrib(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r || in.argc < 4) return value();

		std::string name = in.cx.to_string(in[3]);
		reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t, const char*)>(GLF(BindAttribLocation))((uint32_t) int_arg(in, 1),
		                                                                                          (uint32_t) int_arg(in, 2), name.c_str());
		return value();
	}

	// [size, type, name]; the name alone for a uniform block
	value engine::impl::n_gl_active(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value::null();

		const auto kind = static_cast<gl_active_kind>(int_arg(in, 1));
		uint32_t prog = (uint32_t) int_arg(in, 2);
		uint32_t index = (uint32_t) int_arg(in, 3);

		auto get_prog = reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t, int32_t*)>(GLF(GetProgramiv));
		int32_t max_len = 0;

		if(kind == gl_active_kind::uniform_block_name)
		{
			auto blockiv = reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t, uint32_t, int32_t*)>(GLF(GetActiveUniformBlockiv));
			if(blockiv) blockiv(prog, index, GL_UNIFORM_BLOCK_NAME_LENGTH, &max_len);

			auto f = reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t, int32_t, int32_t*, char*)>(GLF(GetActiveUniformBlockName));
			if(!f || max_len <= 0) return value::null();

			std::string name(size_t(max_len), '\0');
			int32_t got = 0;
			f(prog, index, max_len, &got, name.data());
			name.resize(size_t(std::max(0, std::min(got, max_len))));
			return in.cx.str(name);
		}

		get_prog(prog,
		         kind == gl_active_kind::attrib    ? GL_ACTIVE_ATTRIBUTE_MAX_LENGTH
		         : kind == gl_active_kind::uniform ? GL_ACTIVE_UNIFORM_MAX_LENGTH
		                                           : GL_TRANSFORM_FEEDBACK_VARYING_MAX_LENGTH,
		         &max_len);
		if(max_len <= 0) max_len = 256;

		std::string name(size_t(max_len), '\0');
		int32_t got = 0;
		int32_t size = 0;
		uint32_t type = 0;

		void* f = kind == gl_active_kind::attrib    ? GLF(GetActiveAttrib)
		          : kind == gl_active_kind::uniform ? GLF(GetActiveUniform)
		                                            : GLF(GetTransformFeedbackVarying);
		if(!f) return value::null();

		reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t, int32_t, int32_t*, int32_t*, uint32_t*, char*)>(f)(prog, index, max_len, &got,
		                                                                                                      &size, &type, name.data());
		if(got <= 0 && type == 0) return value::null();

		name.resize(size_t(std::max(0, std::min(got, max_len))));

		value ret = in.cx.array();
		in.cx.set_index(ret, 0, in.cx.int32(size));
		in.cx.set_index(ret, 1, in.cx.num(type));
		in.cx.set_index(ret, 2, in.cx.str(name));
		return ret;
	}

	value engine::impl::n_gl_get(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value::null();

		const auto kind = static_cast<gl_get_kind>(int_arg(in, 1));
		int32_t count = std::max(1, std::min(int_arg(in, 3, 1), 4096));
		uint32_t pname = (uint32_t) int_arg(in, 2);

		value ret = in.cx.array();

		if(kind == gl_get_kind::real)
		{
			std::vector<float> v(size_t(count) + 4, 0.0f);
			reinterpret_cast<void(WINAPI*)(uint32_t, float*)>(GLF(GetFloatv))(pname, v.data());
			for(int i = 0; i < count; i++)
				in.cx.set_index(ret, (uint32_t) i, in.cx.num(v[size_t(i)]));
		}
		else if(kind == gl_get_kind::boolean)
		{
			std::vector<unsigned char> v(size_t(count) + 4, 0);
			reinterpret_cast<void(WINAPI*)(uint32_t, unsigned char*)>(GLF(GetBooleanv))(pname, v.data());
			for(int i = 0; i < count; i++)
				in.cx.set_index(ret, (uint32_t) i, value::boolean(v[size_t(i)] != 0));
		}
		else if(kind == gl_get_kind::integer64)
		{
			std::vector<int64_t> v(size_t(count) + 4, 0);
			if(GLF(GetInteger64v)) reinterpret_cast<void(WINAPI*)(uint32_t, int64_t*)>(GLF(GetInteger64v))(pname, v.data());
			for(int i = 0; i < count; i++)
				in.cx.set_index(ret, (uint32_t) i, in.cx.num((double) v[size_t(i)]));
		}
		else
		{
			std::vector<int32_t> v(size_t(count) + 4, 0);
			reinterpret_cast<void(WINAPI*)(uint32_t, int32_t*)>(GLF(GetIntegerv))(pname, v.data());
			for(int i = 0; i < count; i++)
				in.cx.set_index(
					ret, (uint32_t) i,
					in.cx.num(kind == gl_get_kind::unsigned_integer ? (double) (uint32_t) v[size_t(i)] : (double) v[size_t(i)]));
		}

		return ret;
	}

	value engine::impl::n_gl_get_str(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value::null();

		const char* s = reinterpret_cast<const char*(WINAPI*) (uint32_t)>(GLF(GetString))((uint32_t) int_arg(in, 1));
		return s ? in.cx.str(s) : value::null();
	}

	// getters shaped fn(a, [b, [c,]] out)
	value engine::impl::n_gl_getv(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value::null();

		int32_t fn = int_arg(in, 1);
		int32_t nargs = int_arg(in, 2);
		int32_t count = std::max(1, std::min(int_arg(in, 6, 1), 4096));
		const auto kind = static_cast<gl_getv_kind>(int_arg(in, 7));

		void* f = gl_fn_checked(fn);
		if(!f) return value::null();

		uint32_t a = (uint32_t) (int64_t) num_arg(in, 3);
		uint32_t b = (uint32_t) (int64_t) num_arg(in, 4);
		uint32_t c = (uint32_t) (int64_t) num_arg(in, 5);

		std::vector<int64_t> buf(size_t(count) + 4, 0); // room for any kind
		void* out = buf.data();

		if(fn == GLI_GetInternalformativ)
			reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t, uint32_t, int32_t, void*)>(f)(a, b, c, count, out);
		else if(nargs == 3)
			reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t, uint32_t, void*)>(f)(a, b, c, out);
		else if(nargs == 2)
			reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t, void*)>(f)(a, b, out);
		else
			reinterpret_cast<void(WINAPI*)(uint32_t, void*)>(f)(a, out);

		value ret = in.cx.array();
		for(int i = 0; i < count; i++)
		{
			double v = kind == gl_getv_kind::real               ? (double) reinterpret_cast<float*>(out)[i]
			           : kind == gl_getv_kind::unsigned_integer ? (double) reinterpret_cast<uint32_t*>(out)[i]
			           : kind == gl_getv_kind::integer64        ? (double) reinterpret_cast<int64_t*>(out)[i]
			                                                    : (double) reinterpret_cast<int32_t*>(out)[i];
			in.cx.set_index(ret, (uint32_t) i, in.cx.num(v));
		}

		return ret;
	}

	bool engine::impl::bytes_view(const args& in, const value& v, uint8_t*& data, size_t& size)
	{
		data = nullptr;
		size = 0;
		if(v.is_array_buffer()) return in.cx.array_buffer_data(v, data, size);

		value buffer;
		size_t offset = 0;
		size_t length = 0;
		if(!in.cx.typed_array_view(v, buffer, offset, length)) return false;

		uint8_t* base = nullptr;
		size_t all = 0;
		if(!in.cx.array_buffer_data(buffer, base, all)) return false;
		if(offset > all) return false;

		data = base + offset;
		size = std::min(length, all - offset);
		return true;
	}

	// length -1 = to the end
	bool engine::impl::bytes_part(const args& in, int index, int64_t offset, int64_t length, uint8_t*& data, size_t& size)
	{
		if(in.argc <= index || !bytes_view(in, in[index], data, size)) return false;
		if(offset < 0 || (uint64_t) offset > size) return false;
		if(length < 0) length = (int64_t) size - offset;
		if((uint64_t) length > size - (uint64_t) offset) return false;

		data += offset;
		size = (size_t) length;
		return true;
	}

	// null data = byteLength zero bytes
	value engine::impl::n_gl_buffer_data(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value();

		uint32_t target = (uint32_t) int_arg(in, 1);
		uint32_t usage = (uint32_t) int_arg(in, 5);
		int64_t off = (int64_t) num_arg(in, 3);
		int64_t len = (int64_t) num_arg(in, 4, -1);

		auto f = reinterpret_cast<void(WINAPI*)(uint32_t, intptr_t, const void*, uint32_t)>(GLF(BufferData));

		if(in.argc > 2 && in[2].is_nullish())
		{
			if(len < 0)
			{
				r->ctx->synthesize_error(GL_INVALID_VALUE);
				return value();
			}
			f(target, (intptr_t) len, nullptr, usage);
			return value();
		}

		uint8_t* data = nullptr;
		size_t size = 0;
		if(!bytes_part(in, 2, off, len, data, size))
		{
			r->ctx->synthesize_error(GL_INVALID_VALUE);
			return value();
		}

		f(target, (intptr_t) size, data, usage);
		return value();
	}

	value engine::impl::n_gl_buffer_sub_data(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value();

		// Convert numbers first; valueOf could detach the buffer.
		uint32_t target = (uint32_t) int_arg(in, 1);
		intptr_t dst_offset = (intptr_t) (int64_t) num_arg(in, 2);

		uint8_t* data = nullptr;
		size_t size = 0;
		if(!bytes_part(in, 3, (int64_t) num_arg(in, 4), (int64_t) num_arg(in, 5, -1), data, size))
		{
			r->ctx->synthesize_error(GL_INVALID_VALUE);
			return value();
		}

		reinterpret_cast<void(WINAPI*)(uint32_t, intptr_t, intptr_t, const void*)>(GLF(BufferSubData))(target, dst_offset, (intptr_t) size,
		                                                                                               data);
		return value();
	}

	value engine::impl::n_gl_get_buffer_sub_data(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r || !GLF(MapBufferRange)) return value();

		// Convert numbers first; valueOf could detach the buffer written below.
		uint32_t target = (uint32_t) int_arg(in, 1);
		intptr_t src_offset = (intptr_t) (int64_t) num_arg(in, 2);

		uint8_t* data = nullptr;
		size_t size = 0;
		if(!bytes_part(in, 3, (int64_t) num_arg(in, 4), (int64_t) num_arg(in, 5, -1), data, size))
		{
			r->ctx->synthesize_error(GL_INVALID_VALUE);
			return value();
		}

		if(!size) return value();

		void* p = reinterpret_cast<void*(WINAPI*) (uint32_t, intptr_t, intptr_t, uint32_t)>(GLF(MapBufferRange))(
			target, src_offset, (intptr_t) size, GL_MAP_READ_BIT);
		if(!p) return value();

		memcpy(data, p, size);
		reinterpret_cast<unsigned char(WINAPI*)(uint32_t)>(GLF(UnmapBuffer))(target);
		return value();
	}

	int engine::impl::gl_pixel_bytes(uint32_t format, uint32_t type)
	{
		int comps = 0;
		switch(format)
		{
		case GL_ALPHA:
		case GL_LUMINANCE:
		case GL_RED:
		case GL_RED_INTEGER:
		case GL_DEPTH_COMPONENT:
			comps = 1;
			break;
		case GL_LUMINANCE_ALPHA:
		case GL_RG:
		case GL_RG_INTEGER:
		case GL_DEPTH_STENCIL:
			comps = 2;
			break; // LUMINANCE_ALPHA RG RG_INTEGER DEPTH_STENCIL
		case GL_RGB:
		case GL_RGB_INTEGER:
		case GL_SRGB:
			comps = 3;
			break;
		case GL_RGBA:
		case GL_RGBA_INTEGER:
		case GL_SRGB_ALPHA_EXT:
		case GL_BGRA_EXT:
			comps = 4;
			break;
		default:
			return 0;
		}

		switch(type)
		{
		case GL_BYTE:
		case GL_UNSIGNED_BYTE:
			return comps;
		case GL_SHORT:
		case GL_UNSIGNED_SHORT:
		case GL_HALF_FLOAT:
		case GL_HALF_FLOAT_OES:
			return comps * 2;
		case GL_INT:
		case GL_UNSIGNED_INT:
		case GL_FLOAT:
			return comps * 4;
		case GL_UNSIGNED_SHORT_5_6_5:
		case GL_UNSIGNED_SHORT_4_4_4_4:
		case GL_UNSIGNED_SHORT_5_5_5_1:
			return 2;
		case GL_UNSIGNED_INT_2_10_10_10_REV:
		case GL_UNSIGNED_INT_10F_11F_11F_REV:
		case GL_UNSIGNED_INT_5_9_9_9_REV:
		case GL_UNSIGNED_INT_24_8:
			return 4;
		case GL_FLOAT_32_UNSIGNED_INT_24_8_REV:
			return 8;
		}
		return 0;
	}

	uint16_t engine::impl::half_of(float f)
	{
		uint32_t x;
		memcpy(&x, &f, 4);

		uint32_t sign = (x >> 16) & 0x8000;
		uint32_t e = (x >> 23) & 0xFF;
		uint32_t mant = x & 0x7FFFFF;

		if(e == 255) return (uint16_t) (sign | 0x7C00 | (mant ? 0x200 : 0));

		int ne = (int) e - 127 + 15;
		if(ne >= 31) return (uint16_t) (sign | 0x7C00);
		if(ne <= 0)
		{
			if(ne < -10) return (uint16_t) sign;
			mant |= 0x800000;
			return (uint16_t) (sign | (mant >> (14 - ne)));
		}

		return (uint16_t) (sign | (uint32_t) ne << 10 | (mant >> 13));
	}

	// page source (premultiplied BGRA, or straight RGBA) to tightly packed format/type
	bool engine::impl::gl_convert_dom(const uint8_t* bgra, int w, int h, uint32_t format, uint32_t type, bool premultiply, bool flip,
	                                  bool straight, std::vector<uint8_t>& out)
	{
		int bpp = gl_pixel_bytes(format, type);
		if(bpp <= 0 || format == GL_DEPTH_COMPONENT || format == GL_DEPTH_STENCIL) return false; // a picture has no depth or stencil

		out.assign(size_t(w) * h * bpp, 0);

		for(int y = 0; y < h; y++)
		{
			const uint8_t* src = bgra + size_t(flip ? h - 1 - y : y) * w * 4;
			uint8_t* dst = out.data() + size_t(y) * w * bpp;

			for(int x = 0; x < w; x++, src += 4, dst += bpp)
			{
				float a = src[3] / 255.0f;
				float rr = straight ? src[0] / 255.0f : src[2] / 255.0f;
				float gg = src[1] / 255.0f;
				float bb = straight ? src[2] / 255.0f : src[0] / 255.0f;

				if(straight && premultiply)
				{
					rr *= a;
					gg *= a;
					bb *= a;
				}
				else if(!straight && !premultiply && a > 0)
				{
					rr = std::min(1.0f, rr / a);
					gg = std::min(1.0f, gg / a);
					bb = std::min(1.0f, bb / a);
				}

				float lum = rr; // LUMINANCE takes red, like Chrome
				float c[4] = {};
				int n = 0;

				switch(format)
				{
				case GL_ALPHA:
					c[n++] = a;
					break;
				case GL_LUMINANCE:
				case GL_RED:
				case GL_RED_INTEGER:
					c[n++] = lum;
					break;
				case GL_LUMINANCE_ALPHA:
					c[n++] = lum;
					c[n++] = a;
					break;
				case GL_RG:
				case GL_RG_INTEGER:
					c[n++] = rr;
					c[n++] = gg;
					break;
				case GL_RGB:
				case GL_RGB_INTEGER:
				case GL_SRGB:
					c[n++] = rr;
					c[n++] = gg;
					c[n++] = bb;
					break;
				default:
					c[n++] = rr;
					c[n++] = gg;
					c[n++] = bb;
					c[n++] = a;
					break;
				}

				auto u8 = [](float v)
				{
					return (uint8_t) std::lround(std::max(0.0f, std::min(1.0f, v)) * 255.0f);
				};

				switch(type)
				{
				case GL_UNSIGNED_BYTE:
					for(int i = 0; i < n; i++)
						dst[i] = u8(c[i]);
					break;
				case GL_FLOAT:
					memcpy(dst, c, size_t(n) * 4);
					break;
				case GL_HALF_FLOAT:
				case GL_HALF_FLOAT_OES:
					for(int i = 0; i < n; i++)
					{
						uint16_t hv = half_of(c[i]);
						memcpy(dst + i * 2, &hv, 2);
					}
					break;
				case GL_UNSIGNED_SHORT_5_6_5:
				{
					uint16_t v = (uint16_t) ((std::lround(c[0] * 31) << 11) | (std::lround(c[1] * 63) << 5) | std::lround(c[2] * 31));
					memcpy(dst, &v, 2);
				}
				break;
				case GL_UNSIGNED_SHORT_4_4_4_4:
				{
					uint16_t v = (uint16_t) ((std::lround(c[0] * 15) << 12) | (std::lround(c[1] * 15) << 8) |
					                         (std::lround(c[2] * 15) << 4) | std::lround(c[3] * 15));
					memcpy(dst, &v, 2);
				}
				break;
				case GL_UNSIGNED_SHORT_5_5_5_1:
				{
					uint16_t v = (uint16_t) ((std::lround(c[0] * 31) << 11) | (std::lround(c[1] * 31) << 6) |
					                         (std::lround(c[2] * 31) << 1) | (c[3] >= 0.5f ? 1 : 0));
					memcpy(dst, &v, 2);
				}
				break;
				default:
					return false;
				}
			}
		}

		return true;
	}

	// UNPACK_FLIP_Y and UNPACK_PREMULTIPLY_ALPHA for rows of `row` bytes; flags as in n_gl_tex
	static void flip_premultiply(std::vector<uint8_t>& converted, int64_t w, int64_t h, int64_t d, size_t row, uint32_t format,
	                             uint32_t type, int32_t flags)
	{
		if((flags & 2) && type == GL_UNSIGNED_BYTE && (format == GL_RGBA || format == GL_LUMINANCE_ALPHA))
		{
			int comps = format == GL_RGBA ? 4 : 2;
			for(size_t img = 0; img < size_t(d); img++)
				for(size_t y = 0; y < size_t(h); y++)
				{
					uint8_t* px = converted.data() + (img * size_t(h) + y) * row;
					for(int64_t x = 0; x < w; x++, px += comps)
					{
						uint8_t al = px[comps - 1];
						for(int c = 0; c < comps - 1; c++)
							px[c] = uint8_t((px[c] * al + 127) / 255);
					}
				}
		}

		if(flags & 1)
		{
			std::vector<uint8_t> line(row);
			for(size_t img = 0; img < size_t(d); img++)
			{
				uint8_t* base = converted.data() + img * size_t(h) * row;
				for(size_t y = 0; y < size_t(h) / 2; y++)
				{
					uint8_t* top = base + y * row;
					uint8_t* bot = base + (size_t(h) - 1 - y) * row;
					memcpy(line.data(), top, row);
					memcpy(top, bot, row);
					memcpy(bot, line.data(), row);
				}
			}
		}
	}

	// kind: 0..3 tex(Sub)Image2D/3D, 4..7 compressed ones; args in GL order. data: view, null or unpack offset.
	// flags: 1 flipY, 2 premultiply, 4 page source (BGRA premultiplied), 8 straight RGBA source
	value engine::impl::n_gl_tex(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r || in.argc < 3 || !in[2].is_array()) return value();

		int32_t kind = int_arg(in, 1);
		int32_t flags = int_arg(in, 6);

		int64_t a[11] = {};
		int64_t n = std::min<int64_t>(11, in.cx.length(in[2]));
		for(uint32_t i = 0; i < (uint32_t) n; i++)
			a[i] = int_of<int64_t>(in.cx.to_number(in.cx.get_index(in[2], i)));

		uint32_t target = (uint32_t) a[0];
		int32_t level = (int32_t) a[1];
		int64_t w = 0;
		int64_t h = 0;
		int64_t d = 1;
		uint32_t format = 0;
		uint32_t type = 0;

		switch(kind)
		{
		case 0:
			w = a[3];
			h = a[4];
			format = (uint32_t) a[6];
			type = (uint32_t) a[7];
			break;
		case 1:
			w = a[4];
			h = a[5];
			format = (uint32_t) a[6];
			type = (uint32_t) a[7];
			break;
		case 2:
			w = a[3];
			h = a[4];
			d = a[5];
			format = (uint32_t) a[7];
			type = (uint32_t) a[8];
			break;
		case 3:
			w = a[5];
			h = a[6];
			d = a[7];
			format = (uint32_t) a[8];
			type = (uint32_t) a[9];
			break;
		}

		const uint8_t* data = nullptr;
		size_t size = 0;
		std::vector<uint8_t> converted;
		std::unique_ptr<unpack_guard> tight;
		bool from_buffer = false;

		if(in.argc > 3 && in[3].is_number())
		{
			// without a bound unpack buffer GL would treat the offset as a pointer
			int32_t unpack = 0;
			if(r->ctx->attrs().webgl2)
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t*)>(GLF(GetIntegerv))(GL_PIXEL_UNPACK_BUFFER_BINDING, &unpack);
			if(!unpack)
			{
				r->ctx->synthesize_error(GL_INVALID_OPERATION);
				return value();
			}

			from_buffer = true;
			data = reinterpret_cast<const uint8_t*>(int_of<intptr_t>(in.cx.to_number(in[3])));
		}
		else if(in.argc > 3 && !in[3].is_nullish())
		{
			uint8_t* p = nullptr;
			size_t sz = 0;
			if(!bytes_part(in, 3, (int64_t) num_arg(in, 4), (int64_t) num_arg(in, 5, -1), p, sz))
			{
				r->ctx->synthesize_error(GL_INVALID_VALUE);
				return value();
			}

			data = p;
			size = sz;

			if(flags & 4)
			{
				// the page picks w and h in WebGL 2
				if(w < 0 || h < 0 || w > 0x7FFFFFFF || h > 0x7FFFFFFF || uint64_t(w) * uint64_t(h) > sz / 4 || kind >= 4)
				{
					r->ctx->synthesize_error(GL_INVALID_VALUE);
					return value();
				}
				if(!gl_convert_dom(p, (int) w, (int) h, format, type, (flags & 2) != 0, (flags & 1) != 0, (flags & 8) != 0, converted))
				{
					r->ctx->synthesize_error(GL_INVALID_OPERATION);
					return value();
				}

				data = converted.data();
				size = converted.size();
				tight.reset(new unpack_guard(r->ctx->attrs().webgl2));
			}
			else if(kind < 4 && (flags & 3) && w > 0 && h > 0 && d > 0 && w <= 0x7FFFFFFF && h <= 0x7FFFFFFF && d <= 0x7FFFFFFF)
			{
				// flipY/premultiply for a view; rows honor UNPACK_ALIGNMENT
				int32_t align = 4;
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t*)>(GLF(GetIntegerv))(GL_UNPACK_ALIGNMENT, &align);

				int bpp = gl_pixel_bytes(format, type);
				size_t row =
					bpp > 0 ? (size_t(w) * bpp + size_t(std::max(1, align)) - 1) / size_t(std::max(1, align)) * size_t(std::max(1, align))
							: 0;

				if(row && size_t(h) * size_t(d) <= sz / row)
				{
					converted.assign(p, p + sz);
					flip_premultiply(converted, w, h, d, row, format, type, flags);
					data = converted.data();
				}
			}
		}

		int32_t buf = (int32_t) std::min<size_t>(size, 0x7FFFFFFF);
		// a compressed upload from the unpack buffer names its imageSize, the last of the arguments
		if(from_buffer && kind >= 4 && n > 0) buf = (int32_t) a[n - 1];

		// ANGLE's robust entry points take the data size and never read past it.
		switch(kind)
		{
		case 0:
			if(GLF(TexImage2DRobustANGLE) && !from_buffer)
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, int32_t, int32_t, int32_t, int32_t, uint32_t, uint32_t, int32_t,
				                               const void*)>(GLF(TexImage2DRobustANGLE))(
					target, level, (int32_t) a[2], (int32_t) w, (int32_t) h, (int32_t) a[5], format, type, buf, data);
			else
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, int32_t, int32_t, int32_t, int32_t, uint32_t, uint32_t, const void*)>(
					GLF(TexImage2D))(target, level, (int32_t) a[2], (int32_t) w, (int32_t) h, (int32_t) a[5], format, type, data);
			break;
		case 1:
			if(GLF(TexSubImage2DRobustANGLE) && !from_buffer)
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, int32_t, int32_t, int32_t, int32_t, uint32_t, uint32_t, int32_t,
				                               const void*)>(GLF(TexSubImage2DRobustANGLE))(
					target, level, (int32_t) a[2], (int32_t) a[3], (int32_t) w, (int32_t) h, format, type, buf, data);
			else
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, int32_t, int32_t, int32_t, int32_t, uint32_t, uint32_t, const void*)>(
					GLF(TexSubImage2D))(target, level, (int32_t) a[2], (int32_t) a[3], (int32_t) w, (int32_t) h, format, type, data);
			break;
		case 2:
			if(GLF(TexImage3DRobustANGLE) && !from_buffer)
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, int32_t, int32_t, int32_t, int32_t, int32_t, uint32_t, uint32_t, int32_t,
				                               const void*)>(GLF(TexImage3DRobustANGLE))(
					target, level, (int32_t) a[2], (int32_t) w, (int32_t) h, (int32_t) d, (int32_t) a[6], format, type, buf, data);
			else if(GLF(TexImage3D))
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, int32_t, int32_t, int32_t, int32_t, int32_t, uint32_t, uint32_t,
				                               const void*)>(GLF(TexImage3D))(target, level, (int32_t) a[2], (int32_t) w, (int32_t) h,
				                                                              (int32_t) d, (int32_t) a[6], format, type, data);
			break;
		case 3:
			if(GLF(TexSubImage3DRobustANGLE) && !from_buffer)
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, int32_t, int32_t, int32_t, int32_t, int32_t, int32_t, uint32_t, uint32_t,
				                               int32_t, const void*)>(GLF(TexSubImage3DRobustANGLE))(
					target, level, (int32_t) a[2], (int32_t) a[3], (int32_t) a[4], (int32_t) w, (int32_t) h, (int32_t) d, format, type, buf,
					data);
			else if(GLF(TexSubImage3D))
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, int32_t, int32_t, int32_t, int32_t, int32_t, int32_t, uint32_t, uint32_t,
				                               const void*)>(GLF(TexSubImage3D))(target, level, (int32_t) a[2], (int32_t) a[3],
				                                                                 (int32_t) a[4], (int32_t) w, (int32_t) h, (int32_t) d,
				                                                                 format, type, data);
			break;
		case 4:
			reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, uint32_t, int32_t, int32_t, int32_t, int32_t, const void*)>(
				GLF(CompressedTexImage2D))(target, level, (uint32_t) a[2], (int32_t) a[3], (int32_t) a[4], (int32_t) a[5], buf, data);
			break;
		case 5:
			reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, int32_t, int32_t, int32_t, int32_t, uint32_t, int32_t, const void*)>(
				GLF(CompressedTexSubImage2D))(target, level, (int32_t) a[2], (int32_t) a[3], (int32_t) a[4], (int32_t) a[5],
			                                  (uint32_t) a[6], buf, data);
			break;
		case 6:
			if(GLF(CompressedTexImage3D))
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, uint32_t, int32_t, int32_t, int32_t, int32_t, int32_t, const void*)>(
					GLF(CompressedTexImage3D))(target, level, (uint32_t) a[2], (int32_t) a[3], (int32_t) a[4], (int32_t) a[5],
				                               (int32_t) a[6], buf, data);
			break;
		case 7:
			if(GLF(CompressedTexSubImage3D))
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, int32_t, int32_t, int32_t, int32_t, int32_t, int32_t, uint32_t, int32_t,
				                               const void*)>(GLF(CompressedTexSubImage3D))(target, level, (int32_t) a[2], (int32_t) a[3],
				                                                                           (int32_t) a[4], (int32_t) a[5], (int32_t) a[6],
				                                                                           (int32_t) a[7], (uint32_t) a[8], buf, data);
			break;
		}

		return value();
	}

	value engine::impl::n_gl_read_pixels(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value();

		int32_t x = int_arg(in, 1);
		int32_t y = int_arg(in, 2);
		int32_t w = int_arg(in, 3);
		int32_t h = int_arg(in, 4);
		uint32_t format = (uint32_t) int_arg(in, 5);
		uint32_t type = (uint32_t) int_arg(in, 6);

		if(in.argc > 7 && in[7].is_number())
		{
			// without a bound pack buffer GL would write through the offset
			int32_t pack = 0;
			if(r->ctx->attrs().webgl2)
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t*)>(GLF(GetIntegerv))(GL_PIXEL_PACK_BUFFER_BINDING, &pack);
			if(!pack)
			{
				r->ctx->synthesize_error(GL_INVALID_OPERATION);
				return value();
			}

			reinterpret_cast<void(WINAPI*)(int32_t, int32_t, int32_t, int32_t, uint32_t, uint32_t, void*)>(GLF(ReadPixels))(
				x, y, w, h, format, type, reinterpret_cast<void*>(int_of<intptr_t>(in.cx.to_number(in[7]))));
			return value();
		}

		uint8_t* data = nullptr;
		size_t size = 0;
		if(!bytes_part(in, 7, (int64_t) num_arg(in, 8), -1, data, size))
		{
			r->ctx->synthesize_error(GL_INVALID_VALUE);
			return value();
		}

		if(GLF(ReadPixelsRobustANGLE))
		{
			int32_t length = 0;
			int32_t cols = 0;
			int32_t rows = 0;
			reinterpret_cast<void(WINAPI*)(int32_t, int32_t, int32_t, int32_t, uint32_t, uint32_t, int32_t, int32_t*, int32_t*, int32_t*,
			                               void*)>(GLF(ReadPixelsRobustANGLE))(
				x, y, w, h, format, type, (int32_t) std::min<size_t>(size, 0x7FFFFFFF), &length, &cols, &rows, data);
		}
		else
		{
			int bpp = gl_pixel_bytes(format, type);
			if(bpp <= 0 || size < size_t(std::max(0, w)) * size_t(std::max(0, h)) * size_t(bpp))
			{
				r->ctx->synthesize_error(GL_INVALID_OPERATION);
				return value();
			}

			reinterpret_cast<void(WINAPI*)(int32_t, int32_t, int32_t, int32_t, uint32_t, uint32_t, void*)>(GLF(ReadPixels))(
				x, y, w, h, format, type, data);
		}

		return value();
	}

	// offset and length in elements, length 0 = to the end; kind indexes fns
	value engine::impl::n_gl_uniformv(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value();

		int32_t kind = int_arg(in, 1);
		int32_t loc = int_arg(in, 2);

		// Convert numbers first; valueOf could detach the buffer.
		int32_t src_offset = int_arg(in, 4);
		int32_t src_length = int_arg(in, 5);

		uint8_t* data = nullptr;
		size_t size = 0;
		if(in.argc < 4 || !bytes_view(in, in[3], data, size)) return value();

		// by the kind 16-webgl.js gives uniformv()
		struct uniform_kind
		{
				int function;
				int components; // of one value
		};

		static const uniform_kind kinds[] = {
			{GLI_Uniform1fv, 1},          {GLI_Uniform2fv, 2},         {GLI_Uniform3fv, 3},         {GLI_Uniform4fv, 4},
			{GLI_Uniform1iv, 1},          {GLI_Uniform2iv, 2},         {GLI_Uniform3iv, 3},         {GLI_Uniform4iv, 4},
			{GLI_Uniform1uiv, 1},         {GLI_Uniform2uiv, 2},        {GLI_Uniform3uiv, 3},        {GLI_Uniform4uiv, 4},
			{GLI_UniformMatrix2fv, 4},    {GLI_UniformMatrix3fv, 9},   {GLI_UniformMatrix4fv, 16},  {GLI_UniformMatrix2x3fv, 6},
			{GLI_UniformMatrix3x2fv, 6},  {GLI_UniformMatrix2x4fv, 8}, {GLI_UniformMatrix4x2fv, 8}, {GLI_UniformMatrix3x4fv, 12},
			{GLI_UniformMatrix4x3fv, 12},
		};
		constexpr int k_first_matrix = 12;

		if(kind < 0 || kind >= (int) std::size(kinds)) return value();

		size_t elems = size / 4;
		size_t off = (size_t) std::max(0, src_offset);
		size_t len = (size_t) std::max(0, src_length);
		if(off > elems || (len && off + len > elems))
		{
			r->ctx->synthesize_error(GL_INVALID_VALUE);
			return value();
		}

		if(!len) len = elems - off;

		int c = kinds[kind].components;
		if(len == 0 || len % size_t(c))
		{
			r->ctx->synthesize_error(GL_INVALID_VALUE);
			return value();
		}

		void* f = gl_fns()[kinds[kind].function];
		if(!f) return value();

		int32_t count = (int32_t) (len / size_t(c));
		const void* p = data + off * 4;

		if(kind >= k_first_matrix)
			reinterpret_cast<void(WINAPI*)(int32_t, int32_t, unsigned char, const void*)>(f)(
				loc, count, in.argc > 6 && in.cx.to_bool(in[6]) ? 1 : 0, p);
		else
			reinterpret_cast<void(WINAPI*)(int32_t, int32_t, const void*)>(f)(loc, count, p);

		return value();
	}

	value engine::impl::n_gl_enums(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r || in.argc < 3 || !in[2].is_array()) return value();

		const auto op = static_cast<gl_enums_op>(int_arg(in, 1));

		std::vector<uint32_t> list;
		int64_t n = std::min<int64_t>(64, in.cx.length(in[2]));
		for(uint32_t i = 0; i < (uint32_t) n; i++)
			list.push_back((uint32_t) int_of<int64_t>(in.cx.to_number(in.cx.get_index(in[2], i))));

		int32_t count = (int32_t) list.size();

		switch(op)
		{
		case gl_enums_op::draw_buffers:
		case gl_enums_op::draw_buffers_webgl:
			if(void* f = op == gl_enums_op::draw_buffers ? GLF(DrawBuffers) : GLF(DrawBuffersEXT))
				reinterpret_cast<void(WINAPI*)(int32_t, const uint32_t*)>(f)(count, list.data());
			break;
		case gl_enums_op::invalidate:
			if(GLF(InvalidateFramebuffer))
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, const uint32_t*)>(GLF(InvalidateFramebuffer))((uint32_t) int_arg(in, 3),
				                                                                                                count, list.data());
			break;
		case gl_enums_op::invalidate_sub:
			if(GLF(InvalidateSubFramebuffer))
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, const uint32_t*, int32_t, int32_t, int32_t, int32_t)>(
					GLF(InvalidateSubFramebuffer))((uint32_t) int_arg(in, 3), count, list.data(), int_arg(in, 4), int_arg(in, 5),
				                                   int_arg(in, 6), int_arg(in, 7));
			break;
		}
		return value();
	}

	value engine::impl::n_gl_clear_bufferv(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value();

		const auto kind = static_cast<gl_clear_kind>(int_arg(in, 1));

		// Convert numbers first; valueOf could detach the buffer.
		uint32_t buffer = (uint32_t) int_arg(in, 2);
		int32_t drawbuffer = int_arg(in, 3);
		size_t off = (size_t) std::max(0, int_arg(in, 5)) * 4;

		uint8_t* data = nullptr;
		size_t size = 0;
		if(in.argc < 5 || !bytes_view(in, in[4], data, size)) return value();

		// color needs 4 values, depth or stencil 1
		size_t need = buffer == GL_COLOR ? 16 : 4;
		if(off > size || size - off < need)
		{
			r->ctx->synthesize_error(GL_INVALID_VALUE);
			return value();
		}

		void* f = kind == gl_clear_kind::real      ? GLF(ClearBufferfv)
		          : kind == gl_clear_kind::integer ? GLF(ClearBufferiv)
		                                           : GLF(ClearBufferuiv);
		if(f) reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, const void*)>(f)(buffer, drawbuffer, data + off);

		if(r->draw_fb == 0) r->ctx->set_dirty();
		return value();
	}

	value engine::impl::n_gl_strings(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r || in.argc < 4 || !in[3].is_array()) return value::null();

		const auto op = static_cast<gl_strings_op>(int_arg(in, 1));
		uint32_t prog = (uint32_t) int_arg(in, 2);

		std::vector<std::string> names;
		int64_t n = std::min<int64_t>(1024, in.cx.length(in[3]));
		for(uint32_t i = 0; i < (uint32_t) n; i++)
			names.push_back(in.cx.to_string(in.cx.get_index(in[3], i)));

		std::vector<const char*> ptrs;
		for(auto& s : names)
			ptrs.push_back(s.c_str());

		if(op == gl_strings_op::feedback_varyings)
		{
			if(GLF(TransformFeedbackVaryings))
				reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, const char* const*, uint32_t)>(GLF(TransformFeedbackVaryings))(
					prog, (int32_t) ptrs.size(), ptrs.data(), (uint32_t) int_arg(in, 4));
			return value();
		}

		std::vector<uint32_t> idx(names.size(), 0xFFFFFFFFu);
		if(GLF(GetUniformIndices) && !names.empty())
			reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, const char* const*, uint32_t*)>(GLF(GetUniformIndices))(
				prog, (int32_t) ptrs.size(), ptrs.data(), idx.data());

		value ret = in.cx.array();
		for(size_t i = 0; i < idx.size(); i++)
			in.cx.set_index(ret, (uint32_t) i, in.cx.num((double) idx[i]));
		return ret;
	}

	value engine::impl::n_gl_active_uniforms(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r || in.argc < 4 || !in[2].is_array() || !GLF(GetActiveUniformsiv)) return value::null();

		std::vector<uint32_t> idx;
		int64_t n = std::min<int64_t>(4096, in.cx.length(in[2]));
		for(uint32_t i = 0; i < (uint32_t) n; i++)
			idx.push_back((uint32_t) int_of<int64_t>(in.cx.to_number(in.cx.get_index(in[2], i))));

		std::vector<int32_t> out(idx.size() + 1, 0);
		reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, const uint32_t*, uint32_t, int32_t*)>(GLF(GetActiveUniformsiv))(
			(uint32_t) int_arg(in, 1), (int32_t) idx.size(), idx.data(), (uint32_t) int_arg(in, 3), out.data());

		value ret = in.cx.array();
		for(size_t i = 0; i < idx.size(); i++)
			in.cx.set_index(ret, (uint32_t) i, in.cx.num(out[i]));
		return ret;
	}

	value engine::impl::n_gl_sync(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r || !GLF(FenceSync)) return value();

		const auto op = static_cast<gl_sync_op>(int_arg(in, 1));
		int32_t sid = int_arg(in, 2);

		auto it = r->syncs.find(sid);
		void* s = it == r->syncs.end() ? nullptr : it->second;

		switch(op)
		{
		case gl_sync_op::fence:
		{
			void* sync =
				reinterpret_cast<void*(WINAPI*) (uint32_t, uint32_t)>(GLF(FenceSync))((uint32_t) int_arg(in, 3), (uint32_t) int_arg(in, 4));
			if(!sync) return in.cx.int32(0);

			int id = r->next_sync++;
			r->syncs[id] = sync;
			return in.cx.int32(id);
		}
		case gl_sync_op::client_wait:
			if(!s) return in.cx.num(GL_WAIT_FAILED);
			return in.cx.num((double) reinterpret_cast<uint32_t(WINAPI*)(void*, uint32_t, uint64_t)>(GLF(ClientWaitSync))(
				s, (uint32_t) int_arg(in, 3), (uint64_t) std::max(0.0, num_arg(in, 4))));
		case gl_sync_op::wait:
			if(s) reinterpret_cast<void(WINAPI*)(void*, uint32_t, uint64_t)>(GLF(WaitSync))(s, 0, 0xFFFFFFFFFFFFFFFFull);
			return value();
		case gl_sync_op::del:
			if(s)
			{
				reinterpret_cast<void(WINAPI*)(void*)>(GLF(DeleteSync))(s);
				r->syncs.erase(it);
			}
			return value();
		case gl_sync_op::is:
			return value::boolean(s && reinterpret_cast<unsigned char(WINAPI*)(void*)>(GLF(IsSync))(s) != 0);
		case gl_sync_op::parameter:
		{
			if(!s) return value::null();

			int32_t v = 0;
			int32_t len = 0;
			reinterpret_cast<void(WINAPI*)(void*, uint32_t, int32_t, int32_t*, int32_t*)>(GLF(GetSynciv))(s, (uint32_t) int_arg(in, 3), 1,
			                                                                                              &len, &v);
			return in.cx.num(v);
		}
		}
		return value();
	}

	value engine::impl::n_gl_precision(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value::null();

		int32_t range[2] = {0, 0};
		int32_t precision = 0;
		reinterpret_cast<void(WINAPI*)(uint32_t, uint32_t, int32_t*, int32_t*)>(GLF(GetShaderPrecisionFormat))(
			(uint32_t) int_arg(in, 1), (uint32_t) int_arg(in, 2), range, &precision);

		value ret = in.cx.array();
		in.cx.set_index(ret, 0, in.cx.int32(range[0]));
		in.cx.set_index(ret, 1, in.cx.int32(range[1]));
		in.cx.set_index(ret, 2, in.cx.int32(precision));
		return ret;
	}

	value engine::impl::n_gl_attached(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value::null();

		uint32_t shaders[16] = {};
		int32_t count = 0;
		reinterpret_cast<void(WINAPI*)(uint32_t, int32_t, int32_t*, uint32_t*)>(GLF(GetAttachedShaders))((uint32_t) int_arg(in, 1), 16,
		                                                                                                 &count, shaders);

		value ret = in.cx.array();
		for(int i = 0; i < count && i < 16; i++)
			in.cx.set_index(ret, (uint32_t) i, in.cx.num(shaders[i]));
		return ret;
	}

	value engine::impl::n_gl_multi_draw(const args& in)
	{
		gl_use r = webgl_of(self(in.cx), in);
		if(!r) return value();

		const auto op = static_cast<gl_multi_draw_op>(int_arg(in, 1));
		int32_t count = int_arg(in, 7);
		uint32_t mode = (uint32_t) int_arg(in, 2);

		// Convert numbers first; valueOf could detach the lists' buffers.
		uint32_t type = op >= gl_multi_draw_op::elements ? (uint32_t) int_arg(in, 4) : 0;

		auto list = [&](int k, size_t need) -> const int32_t*
		{
			uint8_t* d = nullptr;
			size_t sz = 0;
			if(in.argc <= k || !bytes_view(in, in[k], d, sz) || sz < need * 4) return nullptr;

			return reinterpret_cast<const int32_t*>(d);
		};

		if(count <= 0) return value();
		size_t n = (size_t) count;

		switch(op)
		{
		case gl_multi_draw_op::arrays:
		{
			auto a = list(3, n);
			auto b = list(4, n);
			if(a && b && GLF(MultiDrawArraysANGLE))
				reinterpret_cast<void(WINAPI*)(uint32_t, const int32_t*, const int32_t*, int32_t)>(GLF(MultiDrawArraysANGLE))(mode, a, b,
				                                                                                                              count);
			break;
		}
		case gl_multi_draw_op::arrays_instanced:
		{
			auto a = list(3, n);
			auto b = list(4, n);
			auto c = list(5, n);
			if(a && b && c && GLF(MultiDrawArraysInstancedANGLE))
				reinterpret_cast<void(WINAPI*)(uint32_t, const int32_t*, const int32_t*, const int32_t*, int32_t)>(
					GLF(MultiDrawArraysInstancedANGLE))(mode, a, b, c, count);
			break;
		}
		case gl_multi_draw_op::elements:
		case gl_multi_draw_op::elements_instanced:
		{
			auto a = list(3, n);
			auto c = list(5, n);
			auto d = op == gl_multi_draw_op::elements_instanced ? list(6, n) : nullptr;
			if(!a || !c || (op == gl_multi_draw_op::elements_instanced && !d)) break;

			std::vector<const void*> offsets(n);
			for(size_t i = 0; i < n; i++)
				offsets[i] = reinterpret_cast<const void*>((intptr_t) c[i]);

			if(op == gl_multi_draw_op::elements && GLF(MultiDrawElementsANGLE))
				reinterpret_cast<void(WINAPI*)(uint32_t, const int32_t*, uint32_t, const void* const*, int32_t)>(
					GLF(MultiDrawElementsANGLE))(mode, a, type, offsets.data(), count);
			else if(op == gl_multi_draw_op::elements_instanced && GLF(MultiDrawElementsInstancedANGLE))
				reinterpret_cast<void(WINAPI*)(uint32_t, const int32_t*, uint32_t, const void* const*, const int32_t*, int32_t)>(
					GLF(MultiDrawElementsInstancedANGLE))(mode, a, type, offsets.data(), d, count);
			break;
		}
		}

		if(r->draw_fb == 0) r->ctx->set_dirty();
		return value();
	}

	// for toDataURL or drawImage
	value engine::impl::n_gl_flush(const args& in)
	{
		impl* m = self(in.cx);
		auto it = m->webgl.find(int_arg(in, 0));
		if(it == m->webgl.end() || !it->second.ctx || !it->second.ctx->dirty() || !m->doc) return value();

		webgl_rec& r = it->second;
		std::vector<uint8_t> pixels;

		if(r.bitmap && r.ctx->present(pixels))
		{
			m->doc->container()->canvas_write(r.bitmap, 0, 0, r.ctx->width(), r.ctx->height(), pixels.data());
			if(auto el = r.el.lock()) m->doc->repaint_element(el);

			// a transferred OffscreenCanvas: flush_webgl won't see this frame dirty any more
			if(r.link) m->push_canvas_commit(r.link, r.bitmap, r.ctx->width(), r.ctx->height(), &pixels);
			m->changed_paint = true;
		}

		return value();
	}

	value engine::impl::n_gl_destroy(const args& in)
	{
		impl* m = self(in.cx);
		auto it = m->webgl.find(int_arg(in, 0));
		if(it == m->webgl.end()) return value();

		// an OffscreenCanvas's bitmap has no element to free it
		if(it->second.offscreen && it->second.bitmap && m->doc) m->doc->container()->canvas_destroy(it->second.bitmap);
		m->webgl.erase(it);
		return value();
	}
} // namespace yurba::html::js
