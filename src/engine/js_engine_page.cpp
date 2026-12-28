#include "js_engine_impl.h"
#include "js_codes.h"
#include <yurba/html/el_anchor.h>
#include <simdutf.h>

namespace yurba::html::js
{
	value engine::impl::time_ranges(const context& cx, const std::vector<media_time_range>& r, value arr, uint32_t& i)
	{
		cx.set_index(arr, i++, cx.int32(static_cast<int32_t>(r.size())));
		for(const auto& t : r)
		{
			cx.set_index(arr, i++, cx.num(t.start));
			cx.set_index(arr, i++, cx.num(t.end));
		}
		return arr;
	}

	// in a frame, its <iframe> goes fullscreen in the parent, up to the top
	value engine::impl::n_fullscreen(const args& in)
	{
		impl* m = self(in.cx);
		bool on = in.argc > 0 && in.cx.to_bool(in[0]);

		if(m->parent_frame)
		{
			impl* p = m->parent_frame;
			auto fe = m->frame_element.lock();
			if(fe && p->alive())
			{
				auto scope = p->enter();
				value args[2] = {p->wrap(fe), p->cx().boolean(on)};
				p->hook("framefullscreen", 2, args);
			}
			return value();
		}

		m->h->fullscreen(on);
		return value();
	}

	value engine::impl::n_pip_open(const args& in)
	{
		impl* m = self(in.cx);
		impl::media_rec* r = m->media_of(media_id(in));
		if(!r) return value::boolean(false);

		auto el = r->el.lock();
		auto pl = r->player.lock();
		if(!el || !pl || !el->is_video()) return value::boolean(false);

		auto st = pl->status();
		if(!m->h->pip_open(pl, st.video_width, st.video_height, !st.paused)) return value::boolean(false);

		el->set_pip(true);
		if(m->doc) m->doc->repaint_element(el);
		m->changed(false);

		return value::boolean(true);
	}

	value engine::impl::n_pip_close(const args& in)
	{
		impl* m = self(in.cx);
		impl::media_rec* r = m->media_of(media_id(in));
		if(r)
		{
			if(auto el = r->el.lock())
			{
				el->set_pip(false);
				if(m->doc) m->doc->repaint_element(el);
				m->changed(false);
			}
		}

		if(in.argc > 1 && in.cx.to_bool(in[1])) m->h->pip_close();
		return value();
	}

	value engine::impl::n_pip_state(const args& in)
	{
		self(in.cx)->h->pip_playing(in.argc > 0 && in.cx.to_bool(in[0]));
		return value();
	}

	// every iframe up to the top must allow fullscreen
	value engine::impl::n_fullscreen_allowed(const args& in)
	{
		for(impl* m = self(in.cx); m && m->parent_frame; m = m->parent_frame)
		{
			auto fe = m->frame_element.lock();
			if(!fe) return value::boolean(false);

			const std::string own = m->page_origin();
			const std::string parent = m->parent_frame->page_origin();
			const auto policy = cors::allow_attribute(fe->get_attr("allow"), "fullscreen", own, parent);

			if(policy == cors::frame_policy::refused) return value::boolean(false);
			if(policy == cors::frame_policy::unnamed && !fe->get_attr("allowfullscreen") && own != parent) return value::boolean(false);
		}
		return value::boolean(true);
	}

	// wheelListen(element | null for window/document, blocking, delta +1/-1)
	value engine::impl::n_wheel_listen(const args& in)
	{
		impl* m = self(in.cx);
		bool blocking = in.argc > 1 && in.cx.to_bool(in[1]);
		int delta = 1;
		if(in.argc > 2) in.cx.to_int32(delta, in[2]);

		m->wheel_any = std::max(0, m->wheel_any + delta);
		if(!blocking) return value();

		element::ptr el = in.argc > 0 && !in[0].is_nullish() ? arg_node(in.cx, in[0]) : nullptr;

		if(!el)
		{
			m->wheel_whole = std::max(0, m->wheel_whole + delta);
		}
		else
		{
			auto& b = m->wheel_blocking[el.get()];
			if(b.count == 0 || b.el.expired()) b = {el, 0};
			b.count += delta;
			if(b.count <= 0) m->wheel_blocking.erase(el.get());
		}

		if(m->alive() && !m->detached) m->h->wheel_listeners_changed();
		return value();
	}

	value engine::impl::n_frame_fullscreen_exit(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		impl* child = m->frame_of(el);

		if(child && child->alive())
		{
			auto scope = child->enter();
			child->hook("fullscreenexit");
		}
		return value();
	}

	// scripts can read only files the user gave the page
	int engine::impl::grant_file(const std::string& path)
	{
		for(size_t i = 0; i < granted_files.size(); i++)
		{
			if(granted_files[i] == path) return int(i) + 1;
		}

		granted_files.push_back(path);
		return int(granted_files.size());
	}

	// [token, name, size, lastModified ms, relativePath] per file
	value engine::impl::file_infos(const context& c, const std::vector<std::string>& paths, bool expand)
	{
		namespace fs = std::filesystem;
		value arr = c.array();
		uint32_t n = 0;

		auto add = [&](const fs::path& p, const std::string& rel)
		{
			std::error_code ec;
			if(!fs::is_regular_file(p, ec) || n >= 10000) return;

			auto size = fs::file_size(p, ec);
			auto time = fs::last_write_time(p, ec);

			double ms = 0;
			if(!ec)
			{
				// file clock epoch is 1601
				auto since = std::chrono::duration_cast<std::chrono::milliseconds>(time.time_since_epoch()).count();
				ms = double(since) - 11644473600000.0;
			}

			std::string u8 = (const char*) p.u8string().c_str();

			value e = c.array();
			c.set_index(e, 0, c.int32(grant_file(u8)));
			c.set_index(e, 1, c.str((const char*) p.filename().u8string().c_str()));
			c.set_index(e, 2, c.num(double(size)));
			c.set_index(e, 3, c.num(ms));
			c.set_index(e, 4, c.str(rel));

			c.set_index(arr, n++, e);
		};

		for(const auto& s : paths)
		{
			fs::path p = fs::path(std::u8string((const char8_t*) s.data(), s.size()));
			std::error_code ec;
			if(expand && fs::is_directory(p, ec))
			{
				std::string base = (const char*) p.filename().u8string().c_str();
				for(auto it = fs::recursive_directory_iterator(p, fs::directory_options::skip_permission_denied, ec);
				    !ec && it != fs::recursive_directory_iterator(); it.increment(ec))
				{
					std::string rel = base + "/" + (const char*) fs::relative(it->path(), p, ec).generic_u8string().c_str();
					add(it->path(), rel);
				}
			}
			else
			{
				add(p, "");
			}
		}

		return arr;
	}

	value engine::impl::n_choose_color(const args& in)
	{
		impl* m = self(in.cx);
		return value::boolean(in.argc > 1 && m->h->choose_color(uint64_t(int_arg(in, 0)), in.cx.to_string(in[1])));
	}

	value engine::impl::n_choose_files(const args& in)
	{
		impl* m = self(in.cx);
		return value::boolean(m->h->choose_files(uint64_t(int_arg(in, 0)), in.argc > 1 && in.cx.to_bool(in[1]),
		                                         in.argc > 2 && in[2].is_string() ? in.cx.to_string(in[2]) : std::string(),
		                                         in.argc > 3 && in.cx.to_bool(in[3])));
	}

	value engine::impl::n_print(const args& in)
	{
		impl* m = self(in.cx);
		m->flush_canvas_ops();

		if(m->root_frame && m->root_frame != m)
			m->root_frame->h->print_page();
		else
			m->h->print_page();

		return value();
	}

	value engine::impl::n_drag_begin(const args& in)
	{
		impl* m = self(in.cx);
		if(m->doc) m->doc->begin_drag();
		return value();
	}

	// navigateForm(form, action, method, contentType, body, submitter)
	value engine::impl::n_navigate_form(const args& in)
	{
		NODE_ARG(form, 0);
		impl* m = self(in.cx);
		if(m->forms_blocked()) return value();

		std::string action = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		std::string method = in.argc > 2 ? in.cx.to_string(in[2]) : "post";
		std::string type = in.argc > 3 ? in.cx.to_string(in[3]) : "";

		bool threw = false;
		std::string body = in.argc > 4 ? bytes_of(in.cx, in[4], &threw) : "";
		if(threw) return value::exception();

		element::ptr submitter = in.argc > 5 ? arg_node(in.cx, in[5]) : nullptr;

		m->doc->container()->navigate_form(action.c_str(), method.c_str(), type.c_str(), body, form, submitter);
		return value();
	}

	value engine::impl::n_file_read(const args& in)
	{
		impl* m = self(in.cx);
		int32_t t = int_arg(in, 0);
		if(t < 1 || size_t(t) > m->granted_files.size()) return value::null();

		std::ifstream f(std::filesystem::path(
							std::u8string((const char8_t*) m->granted_files[size_t(t) - 1].data(), m->granted_files[size_t(t) - 1].size())),
		                std::ios::binary);
		if(!f) return value::null();

		f.seekg(0, std::ios::end);
		auto size = (uint64_t) f.tellg();
		if(size > (uint64_t(2) << 30)) return value::null();

		f.seekg(0);
		std::string bytes(size_t(size), '\0');
		if(size && !f.read(bytes.data(), std::streamsize(size))) return value::null();

		return in.cx.array_buffer(bytes);
	}

	// Engine text positions are UTF-8 byte offsets; scripts count UTF-16 units.
	size_t engine::impl::utf16_of(const std::string& s, size_t bytes)
	{
		return simdutf::utf16_length_from_utf8(s.data(), std::min(bytes, s.size()));
	}

	size_t engine::impl::bytes_of_utf16(const std::string& s, size_t units)
	{
		size_t n = 0;
		size_t i = 0;

		while(i < s.size() && n < units)
		{
			unsigned char c = (unsigned char) s[i];
			size_t len = c < 0x80 ? 1 : c < 0xE0 ? 2 : c < 0xF0 ? 3 : 4;
			n += len == 4 ? 2 : 1;
			i += len;
		}

		return std::min(i, s.size());
	}

	bool engine::impl::script_node(const element::ptr& child, bool& in_run)
	{
		if(hidden(child))
		{
			in_run = false;
			return false;
		}

		if(is_piece(child))
		{
			bool first = !in_run || child->script_data();
			in_run = true;
			return first;
		}

		in_run = false;
		return true;
	}

	// the engine's child indexes include generated children
	size_t engine::impl::engine_offset(const element::ptr& el, double offset)
	{
		size_t o = int_of<size_t>(offset);

		if(el->is_text())
		{
			std::string t;
			el->get_text(t);
			return bytes_of_utf16(t, o);
		}

		size_t i = 0;
		size_t n = 0;
		size_t after_last = 0;
		bool in_run = false;

		for(const auto& child : el->children())
		{
			if(script_node(child, in_run) && n++ == o) return i;
			i++;
			if(!hidden(child)) after_last = i;
		}

		return after_last;
	}

	double engine::impl::script_offset(const element::ptr& el, size_t offset)
	{
		if(el->is_text())
		{
			std::string t;
			el->get_text(t);
			return double(utf16_of(t, offset));
		}

		size_t i = 0;
		size_t n = 0;
		bool in_run = false;

		for(const auto& child : el->children())
		{
			if(i++ >= offset) break;
			if(script_node(child, in_run)) n++;
		}

		return double(n);
	}

	value engine::impl::n_sel_get(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc) return value::null();

		const auto& s = m->doc->selection();
		if(!s.start_el || !s.end_el) return value::null();

		value a = in.cx.array();
		in.cx.set_index(a, 0, m->wrap(s.start_el));
		in.cx.set_index(a, 1, in.cx.num(script_offset(s.start_el, s.start)));
		in.cx.set_index(a, 2, m->wrap(s.end_el));
		in.cx.set_index(a, 3, in.cx.num(script_offset(s.end_el, s.end)));
		return a;
	}

	value engine::impl::n_sel_set(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc) return value();

		element::ptr a = in.argc > 0 && !in[0].is_nullish() ? arg_node(in.cx, in[0]) : nullptr;
		element::ptr f = in.argc > 2 && !in[2].is_nullish() ? arg_node(in.cx, in[2]) : a;

		if(!a)
		{
			m->doc->clear_selection();
			m->changed(false);
			return value();
		}

		text_range r;
		r.start_el = a;
		r.start = engine_offset(a, num_arg(in, 1));
		r.end_el = f;
		r.end = engine_offset(f, in.argc > 3 ? num_arg(in, 3) : num_arg(in, 1));

		m->doc->set_selection(r);
		m->doc->set_caret_visible(true);
		m->changed(false);
		return value();
	}

	value engine::impl::n_caret_rect(const args& in)
	{
		impl* m = self(in.cx);
		NODE_ARG(el, 0);

		m->ensure_layout();
		position rc;
		if(!m->doc->caret_rect(el, engine_offset(el, num_arg(in, 1)), rc)) return value::null();

		value a = in.cx.array();
		const double v[4] = {(double) (float) rc.x, (double) (float) rc.y, (double) (float) rc.width, (double) (float) rc.height};
		for(uint32_t i = 0; i < 4; i++)
			in.cx.set_index(a, i, in.cx.num(v[i]));
		return a;
	}

	value engine::impl::n_caret_from_point(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc) return value::null();

		m->ensure_layout();
		element::ptr within = in.argc > 2 && !in[2].is_nullish() ? arg_node(in.cx, in[2]) : nullptr;

		element::ptr el;
		size_t offset = 0;
		if(!m->doc->text_position_at(pixel_t(float(num_arg(in, 0))), pixel_t(float(num_arg(in, 1))), el, offset, within))
			return value::null();

		value a = in.cx.array();
		in.cx.set_index(a, 0, m->wrap(el));
		in.cx.set_index(a, 1, in.cx.num(script_offset(el, offset)));
		return a;
	}

	value engine::impl::n_range_rects(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc) return in.cx.array();

		element::ptr s = in.argc > 0 && !in[0].is_nullish() ? arg_node(in.cx, in[0]) : nullptr;
		element::ptr e = in.argc > 2 && !in[2].is_nullish() ? arg_node(in.cx, in[2]) : nullptr;
		if(!s || !e) return in.cx.array();

		m->ensure_layout();

		auto text_at = [](element::ptr el, size_t off, bool forward, element::ptr& out, size_t& out_off)
		{
			if(el->is_text())
			{
				out = el;
				out_off = off;
				return true;
			}

			std::vector<element::ptr> texts;

			std::function<void(const element::ptr&)> walk = [&](const element::ptr& n)
			{
				if(n->is_text()) texts.push_back(n);
				for(const auto& c : n->children())
					walk(c);
			};

			const auto& kids = el->children();
			if(forward)
			{
				size_t i = 0;
				for(const auto& k : kids)
				{
					if(i++ >= off && texts.empty()) walk(k);
				}
				if(texts.empty()) return false;

				out = texts.front();
				out_off = 0;
			}
			else
			{
				size_t i = 0;
				for(const auto& k : kids)
				{
					if(i++ < off) walk(k);
				}
				if(texts.empty()) return false;

				out = texts.back();
				std::string t;
				out->get_text(t);
				out_off = t.size();
			}

			return true;
		};

		text_range r;
		if(!text_at(s, engine_offset(s, num_arg(in, 1)), true, r.start_el, r.start) ||
		   !text_at(e, engine_offset(e, num_arg(in, 3)), false, r.end_el, r.end))
			return in.cx.array();

		position::vector rects;
		std::vector<element::ptr> texts;
		m->doc->range_rects(r, rects, &texts);

		value a = in.cx.array();
		uint32_t i = 0;
		for(size_t k = 0; k < rects.size(); k++)
		{
			const position& rc = rects[k];
			in.cx.set_index(a, i++, in.cx.num((float) rc.x));
			in.cx.set_index(a, i++, in.cx.num((float) rc.y));
			in.cx.set_index(a, i++, in.cx.num((float) rc.width));
			in.cx.set_index(a, i++, in.cx.num((float) rc.height));
			in.cx.set_index(a, i++, m->wrap(texts[k]));
		}

		return a;
	}

	value engine::impl::n_editing_host(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc || in.argc < 1 || in[0].is_nullish()) return value::null();

		element::ptr el = arg_node(in.cx, in[0]);
		if(!el) return value::null();

		auto host = m->doc->editing_host(el);
		return host ? m->wrap(host) : value::null();
	}

	value engine::impl::clipboard_data(context cx)
	{
		value a = cx.array();
		cx.set_index(a, 0, cx.str(doc->container()->get_clipboard_text()));
		cx.set_index(a, 1, cx.str(doc->container()->get_clipboard_html()));
		return a;
	}

	// [text, html], or null when the page may not read the clipboard. The permission is asked here again: a page can
	// replace the promise methods the script side waits for it with.
	value engine::impl::n_clipboard_read(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc || m->page_origin() == "null" || m->h->permission("clipboard-read", false) != 1) return value::null();
		return m->clipboard_data(in.cx);
	}

	// the same for the user's own paste: only while their Ctrl+key is being handled
	value engine::impl::n_clipboard_paste(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc || !m->ctrl_key_down) return value::null();
		return m->clipboard_data(in.cx);
	}

	// false: no click or key of the user in the last 5 seconds
	value engine::impl::n_clipboard_write(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc || m->now() - m->user_active > 5000) return value::boolean(false);

		std::string text = in.argc > 0 ? in.cx.to_string(in[0]) : std::string();
		std::string html = in.argc > 1 && in[1].is_string() ? in.cx.to_string(in[1]) : std::string();

		m->doc->container()->set_clipboard_data(text, html);
		return value::boolean(true);
	}

	value engine::impl::n_design_mode(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc) return value::boolean(false);

		if(in.argc > 0)
		{
			m->doc->set_design_mode(in.cx.to_bool(in[0]));
			m->changed(false);
		}

		return value::boolean(m->doc->design_mode());
	}

	// false = no prompt, all denied
	value engine::impl::n_request_permission(const args& in)
	{
		impl* m = self(in.cx);
		int32_t id = int_arg(in, 0);

		std::vector<std::string> names;
		if(in.argc > 1 && in[1].is_array())
		{
			int64_t n = in.cx.length(in[1]);
			for(uint32_t i = 0; i < n && i < 8; i++)
				names.push_back(in.cx.to_string(in.cx.get_index(in[1], i)));
		}

		return value::boolean(!names.empty() && m->h->permission_request(uint64_t(id), names));
	}

	value engine::impl::n_request_display(const args& in)
	{
		impl* m = self(in.cx);
		std::string surface = in.argc > 2 && in[2].is_string() ? in.cx.to_string(in[2]) : std::string();
		return value::boolean(m->h->display_request(uint64_t(int_arg(in, 0)), in.argc > 1 && in.cx.to_bool(in[1]), surface));
	}

	value engine::impl::n_capture_devices(const args& in)
	{
		impl* m = self(in.cx);
		value arr = in.cx.array();
		uint32_t i = 0;

		for(const auto& d : m->h->capture_devices())
		{
			value e = in.cx.array();
			in.cx.set_index(e, 0, in.cx.int32(d.kind));
			in.cx.set_index(e, 1, in.cx.str(d.id));
			in.cx.set_index(e, 2, in.cx.str(d.label));
			in.cx.set_index(e, 3, in.cx.str(d.group));
			in.cx.set_index(e, 4, value::boolean(d.is_default));
			in.cx.set_index(arr, i++, e);
		}

		return arr;
	}

	// captureOpen(request, kind, deviceId, width, height, frameRate)
	value engine::impl::n_capture_open(const args& in)
	{
		impl* m = self(in.cx);
		html::capture_request r;
		int32_t req = int_arg(in, 0);
		r.kind = int_arg(in, 1);
		r.device_id = in.argc > 2 && in[2].is_string() ? in.cx.to_string(in[2]) : std::string();
		r.width = int_arg(in, 3);
		r.height = int_arg(in, 4);
		r.frame_rate = num_arg(in, 5);

		std::shared_ptr<net_inbox> inbox = m->inbox;
		m->h->capture_open(r,
		                   [inbox, req](std::shared_ptr<html::capture_source> src, const std::string& error)
		                   {
							   net_event e;
							   e.kind = net_event::k_capture;
							   e.op = req;
							   e.capture = std::move(src);
							   e.data = error;
							   inbox->push(std::move(e));
						   });
		return value();
	}

	value engine::impl::n_capture_stop(const args& in)
	{
		impl* m = self(in.cx);
		if(m->tracks.erase(int_arg(in, 0))) m->capture_report();
		return value();
	}

	value engine::impl::n_capture_clone(const args& in)
	{
		impl* m = self(in.cx);
		auto it = m->tracks.find(int_arg(in, 0));
		if(it == m->tracks.end()) return in.cx.int32(0);

		int id = m->next_track++;
		auto device = std::static_pointer_cast<track_source>(it->second.src)->device();
		m->tracks[id] = {std::make_shared<track_source>(device), it->second.kind, it->second.remote, it->second.fed};
		return in.cx.int32(id);
	}

	value engine::impl::n_bc_open(const args& in)
	{
		impl* m = self(in.cx);
		std::string origin = m->page_origin();
		if(origin == "null" || origin.empty()) return in.cx.int32(0);

		broadcast_entry b;
		b.key = origin + "\n" + (in.argc > 0 ? in.cx.to_string(in[0]) : std::string());

		std::lock_guard<std::mutex> guard(g_broadcast_lock);
		b.inbox = m->inbox;
		b.id = g_broadcast_next++;
		g_broadcast.push_back(b);

		m->broadcast_ids.insert(b.id);
		return in.cx.int32(b.id);
	}

	value engine::impl::n_bc_post(const args& in)
	{
		impl* m = self(in.cx);
		int id = int_arg(in, 0);
		std::string bytes = in.argc > 1 ? bytes_of(in.cx, in[1]) : std::string();
		if(!m->broadcast_ids.contains(id)) return value();

		std::vector<std::pair<std::shared_ptr<net_inbox>, int>> to;
		std::function<void(const std::string&, const std::string&)> relay;
		std::string key;

		{
			std::lock_guard<std::mutex> guard(g_broadcast_lock);
			relay = g_broadcast_relay;
			for(const auto& b : g_broadcast)
			{
				if(b.id == id) key = b.key;
			}

			for(const auto& b : g_broadcast)
			{
				if(b.id == id || b.key != key) continue;
				if(auto box = b.inbox.lock()) to.emplace_back(box, b.id);
			}
		}

		for(auto& t : to)
		{
			net_event e;
			e.kind = net_event::k_broadcast;
			e.op = t.second;
			e.data = bytes;
			t.first->push(std::move(e));
		}

		if(relay && !key.empty()) relay(key, bytes);
		return value();
	}

	value engine::impl::n_bc_close(const args& in)
	{
		impl* m = self(in.cx);
		int id = int_arg(in, 0);
		if(!m->broadcast_ids.erase(id)) return value();

		std::lock_guard<std::mutex> guard(g_broadcast_lock);
		std::erase_if(g_broadcast, [&](const broadcast_entry& b) { return b.id == id; });
		return value();
	}

	value engine::impl::n_speech_voices(const args& in)
	{
		impl* m = self(in.cx);
		value arr = in.cx.array();
		auto* s = m->speech_of();
		if(!s) return arr;

		uint32_t i = 0;
		for(const auto& v : s->voices())
		{
			value e = in.cx.array();
			in.cx.set_index(e, 0, in.cx.str(v.uri));
			in.cx.set_index(e, 1, in.cx.str(v.name));
			in.cx.set_index(e, 2, in.cx.str(v.lang));
			in.cx.set_index(e, 3, value::boolean(v.is_default));
			in.cx.set_index(arr, i++, e);
		}

		return arr;
	}

	value engine::impl::n_speech_speak(const args& in)
	{
		impl* m = self(in.cx);
		auto* s = m->speech_of();
		if(!s) return value::boolean(false);

		html::speech_request r;
		r.id = int_arg(in, 0);
		r.text = in.argc > 1 ? in.cx.to_string(in[1]) : std::string();
		r.voice_uri = in.argc > 2 && in[2].is_string() ? in.cx.to_string(in[2]) : std::string();
		r.lang = in.argc > 3 && in[3].is_string() ? in.cx.to_string(in[3]) : std::string();
		r.rate = num_arg(in, 4, 1);
		r.pitch = num_arg(in, 5, 1);
		r.volume = num_arg(in, 6, 1);

		s->speak(r);
		return value::boolean(true);
	}

	value engine::impl::n_speech_control(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->speech) return value();

		switch(static_cast<speech_call>(int_arg(in, 0)))
		{
		case speech_call::cancel:
			m->speech->cancel();
			break;
		case speech_call::pause:
			m->speech->pause();
			break;
		case speech_call::resume:
			m->speech->resume();
			break;
		}
		return value();
	}

	value engine::impl::n_capture_enable(const args& in)
	{
		impl* m = self(in.cx);
		auto it = m->tracks.find(int_arg(in, 0));
		if(it != m->tracks.end()) std::static_pointer_cast<track_source>(it->second.src)->enable(in.argc > 1 && in.cx.to_bool(in[1]));
		return value();
	}

	value engine::impl::n_capture_info(const args& in)
	{
		impl* m = self(in.cx);
		auto it = m->tracks.find(int_arg(in, 0));
		if(it == m->tracks.end()) return value::null();

		auto st = it->second.src->settings();
		auto caps = it->second.src->capabilities();
		bool ended = it->second.src->ended();
		if(ended) m->capture_report();

		value a = in.cx.array();
		const value items[] = {in.cx.int32(it->second.kind),
		                       value::boolean(ended),
		                       in.cx.int32(st.width),
		                       in.cx.int32(st.height),
		                       in.cx.num(st.frame_rate),
		                       in.cx.str(m->h->capture_public_id(st.device_id)),
		                       in.cx.str(st.label),
		                       in.cx.str(m->h->capture_public_id(st.group)),
		                       in.cx.int32(st.sample_rate),
		                       in.cx.int32(st.channels),
		                       in.cx.int32(caps.min_width),
		                       in.cx.int32(caps.max_width),
		                       in.cx.int32(caps.min_height),
		                       in.cx.int32(caps.max_height),
		                       in.cx.num(caps.max_frame_rate),
		                       in.cx.str(st.display_surface),
		                       in.cx.num(caps.exposure_time.min),
		                       in.cx.num(caps.exposure_time.max),
		                       in.cx.num(caps.exposure_time.step),
		                       in.cx.num(caps.exposure_time.value),
		                       in.cx.num(caps.focus_distance.min),
		                       in.cx.num(caps.focus_distance.max),
		                       in.cx.num(caps.focus_distance.step),
		                       in.cx.num(caps.focus_distance.value),
		                       in.cx.int32(caps.max_photo_width),
		                       in.cx.int32(caps.max_photo_height)};

		uint32_t i = 0;
		for(const value& v : items)
			in.cx.set_index(a, i++, v);
		return a;
	}

	// captureCanvas(label, frameRate) -> track: canvas.captureStream()
	value engine::impl::n_capture_canvas(const args& in)
	{
		impl* m = self(in.cx);
		auto src = std::make_shared<fed_source>(in.argc > 0 ? in.cx.to_string(in[0]) : std::string(), num_arg(in, 1, 0));
		int id = m->next_track++;
		m->tracks[id] = {std::make_shared<track_source>(src), html::capture_video, true, src};
		return in.cx.int32(id);
	}

	// canvasFrame(track, context, width, height): the 2D canvas's pixels as the track's next frame; false when
	// the canvas is not origin-clean
	value engine::impl::n_canvas_frame(const args& in)
	{
		impl* m = self(in.cx);
		m->flush_canvas_ops();

		auto it = m->tracks.find(int_arg(in, 0));
		if(it == m->tracks.end() || !it->second.fed || !m->doc) return value::boolean(true);

		int64_t id = 0;
		if(in.argc > 1) in.cx.to_int64(id, in[1]);

		int32_t w = int_arg(in, 2);
		int32_t h = int_arg(in, 3);

		if(m->canvas_tainted(static_cast<uint_ptr>(id))) return value::boolean(false);
		if(w <= 0 || h <= 0) return value::boolean(true);

		std::vector<unsigned char> pixels;
		if(m->doc->container()->canvas_read(static_cast<uint_ptr>(id), 0, 0, w, h, pixels) && pixels.size() >= size_t(w) * size_t(h) * 4)
			it->second.fed->push(w, h, std::move(pixels));

		return value::boolean(true);
	}

	value engine::impl::n_capture_level(const args& in)
	{
		impl* m = self(in.cx);
		auto it = m->tracks.find(int_arg(in, 0));
		return in.cx.num(it == m->tracks.end() ? 0.0 : double(it->second.src->level()));
	}

	value engine::impl::n_child_generation(const args& in)
	{
		return in.cx.int32(static_cast<int32_t>(self(in.cx)->child_generation));
	}

	value engine::impl::n_dom_generation(const args& in)
	{
		return in.cx.int32(static_cast<int32_t>(self(in.cx)->dom_generation));
	}

	value engine::impl::n_images(const args& in)
	{
		impl* m = self(in.cx);
		std::vector<element::ptr> found;

		if(m->doc)
		{
			for(el_image* img : m->doc->image_elements())
			{
				element::ptr el = img->shared_from_this();
				if(connected(el)) found.push_back(el);
			}
		}

		return nodes_array(m, found);
	}

	// [img, source, img, source...] for the connected images: the source the engine loads (srcset or <picture>
	// choice, see n_image_current), else the src attribute, else null. One call for imagesFor's whole index.
	value engine::impl::n_image_sources(const args& in)
	{
		impl* m = self(in.cx);
		std::vector<element::ptr> found;
		std::vector<const char*> srcs;

		if(m->doc)
		{
			for(el_image* img : m->doc->image_elements())
			{
				element::ptr el = img->shared_from_this();
				if(!connected(el)) continue;

				found.push_back(el);
				srcs.push_back(!img->get_src().empty() ? img->get_src().c_str() : img->get_attr("src"));
			}
		}

		return in.cx.array_of(found.size() * 2,
		                      [&](size_t i)
		                      {
								  if(i % 2 == 0) return m->wrap(found[i / 2]);
								  const char* s = srcs[i / 2];
								  return s ? in.cx.str(s) : value::null();
							  });
	}

	value engine::impl::n_base_href(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc) return value::null();

		std::vector<element::ptr> found;
		for(element* b : m->doc->base_elements())
		{
			element::ptr el = b->shared_from_this();
			if(el->get_attr("href") && connected(el)) found.push_back(el);
		}

		if(found.empty()) return value::null();

		element::ptr first = found.front();
		if(found.size() > 1)
		{
			std::function<bool(const element::ptr&)> walk = [&](const element::ptr& el)
			{
				for(const auto& f : found)
				{
					if(f == el)
					{
						first = el;
						return true;
					}
				}

				for(const auto& child : el->children())
				{
					if(walk(child)) return true;
				}

				return false;
			};
			walk(m->doc->root());
		}

		return in.cx.str(first->get_attr("href"));
	}

	value engine::impl::n_by_id(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc || !m->doc->root() || in.argc < 1) return value::null();

		std::string id = in.cx.to_string(in[0]);
		if(id.empty()) return value::null();

		element::ptr el = m->named_lookup(id, false);
		return el ? m->wrap(el) : value::null();
	}

	// document.querySelector('#name') for a plain ASCII identifier: getElementById's index, as both find the first
	// element of that id in tree order. A quirks document matches ids ignoring ASCII case, so it stays the
	// selector's; undefined for any query this doesn't answer.
	value engine::impl::n_select_id(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 1 || !in[0].is_string() || !m->doc || !m->doc->root() || m->doc->mode() == quirks_mode) return value();

		std::string sel = in.cx.to_string(in[0]);
		if(sel.size() < 2 || sel[0] != '#') return value();

		size_t i = 1;
		if(sel[i] == '-') i++;
		if(i >= sel.size()) return value();

		for(size_t k = i; k < sel.size(); k++)
		{
			const char c = sel[k];
			const bool letter = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_';
			if(!letter && (k == i || !((c >= '0' && c <= '9') || c == '-'))) return value();
		}

		element::ptr el = m->named_lookup(sel.substr(1), false);
		return el ? m->wrap(el) : value::null();
	}

	// whether el has an element child script sees: an insertion looks for scripts and style sheets under the node
	// only when it has one (a selector query per appendChild of a leaf was a sixth of its time)
	value engine::impl::n_has_element_child(const args& in)
	{
		NODE_ARG(el, 0);
		for(const auto& c : el->children())
		{
			if(!hidden(c) && node_type(c.get()) == node_element) return value::boolean(true);
		}

		return value::boolean(false);
	}

	// a two-item Uint32Array over the engine's attribute generations ([0] style attributes, [1] any attribute):
	// CSSStyleDeclaration and DOMTokenList read them straight from memory to see that no style or class attribute
	// changed since they last read their element's, without a call per element.style or classList call. Made per
	// document (docInit): an external buffer can't go into the snapshot.
	value engine::impl::n_style_generations(const args& in)
	{
		static_assert(sizeof(html::attr_generations) == 2 * sizeof(uint32_t));
		v8::Isolate* iso = in.cx.isolate();
		std::unique_ptr<v8::BackingStore> store = v8::ArrayBuffer::NewBackingStore(html::attr_generations, sizeof(html::attr_generations),
		                                                                           v8::BackingStore::EmptyDeleter, nullptr);
		v8::Local<v8::ArrayBuffer> buf = v8::ArrayBuffer::New(iso, std::move(store));
		return value(v8::Local<v8::Value>(v8::Uint32Array::New(buf, 0, 2)));
	}

	value engine::impl::n_img_generation(const args& in)
	{
		return in.cx.int32(static_cast<int32_t>(self(in.cx)->img_generation));
	}

	value engine::impl::n_canvas_text_width(const args& in)
	{
		impl* m = self(in.cx);
		m->flush_canvas_ops();

		if(in.argc < 2) return in.cx.num(0);

		int64_t id = 0;
		in.cx.to_int64(id, in[0]);
		return in.cx.num(m->doc->container()->canvas_text_width(static_cast<uint_ptr>(id), in.cx.to_string(in[1])));
	}

	// canvasQuery(handle, query, numbers, text)
	value engine::impl::n_canvas_query(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 2 || !m->doc) return value::null();

		int64_t id = 0;
		int32_t q = 0;
		in.cx.to_int64(id, in[0]);
		in.cx.to_int32(q, in[1]);

		if(q < canvas_query_point_in_path || q > canvas_query_color) return value::null();
		if(q != canvas_query_color) m->flush_canvas_ops();

		canvas_call call;
		if(in.argc > 2 && in[2].is_array())
		{
			value len_v = in.cx.get(in[2], "length");
			int64_t len = 0;
			in.cx.to_int64(len, len_v);
			call.count = static_cast<int>(std::clamp<int64_t>(len, 0, sizeof(call.num) / sizeof(call.num[0])));

			for(int i = 0; i < call.count; i++)
			{
				value v = in.cx.get_index(in[2], static_cast<uint32_t>(i));
				in.cx.to_number(call.num[i], v);
			}
		}

		if(in.argc > 3) call.text = in.cx.to_string(in[3]);
		call.doc = m->doc.get();

		std::vector<double> out;
		if(!m->doc->container()->canvas_query(static_cast<uint_ptr>(id), static_cast<canvas_query_code>(q), call, out))
			return value::null();

		value arr = in.cx.array();
		for(size_t i = 0; i < out.size(); i++)
			in.cx.set_index(arr, static_cast<uint32_t>(i), in.cx.num(out[i]));
		return arr;
	}

	size_t engine::impl::utf16_index(const std::string& s, size_t byte_offset)
	{
		size_t index = 0;
		for(size_t i = 0; i < byte_offset && i < s.size(); i++)
		{
			unsigned char c = (unsigned char) s[i];
			if((c & 0xC0) != 0x80) index += c >= 0xF0 ? 2 : 1;
		}
		return index;
	}

	size_t engine::impl::byte_offset(const std::string& s, size_t utf16)
	{
		size_t index = 0;
		for(size_t i = 0; i < s.size(); i++)
		{
			unsigned char c = (unsigned char) s[i];
			if((c & 0xC0) != 0x80)
			{
				if(index >= utf16) return i;
				index += c >= 0xF0 ? 2 : 1;
			}
		}
		return s.size();
	}

	value engine::impl::n_field_value(const args& in)
	{
		NODE_ARG(el, 0);
		auto ctl = control_of(el);
		if(!ctl) return value::null();

		ctl->text_children_changed();
		return in.cx.str(ctl->value());
	}

	std::array<int32_t, 3> engine::impl::field_selection(const el_control& ctl)
	{
		size_t start;
		size_t end;
		ctl.selection(start, end);

		const int32_t from = (int32_t) utf16_index(ctl.value(), start);
		return {from, end == start ? from : (int32_t) utf16_index(ctl.value(), end), ctl.caret() == start ? 0 : 1};
	}

	// 0: no field, 1: set, 3: and its selection moved
	value engine::impl::n_set_field_value(const args& in)
	{
		NODE_ARG(el, 0);
		auto ctl = control_of(el);
		if(!ctl) return in.cx.int32(0);

		const auto before = field_selection(*ctl);
		std::string text = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		ctl->set_value(text, false);
		const bool moved = field_selection(*ctl) != before;

		if(connected(el))
		{
			self(in.cx)->doc->validity_changed(el);
			self(in.cx)->doc->repaint_element(el);
			self(in.cx)->changed(true, true);
		}

		return in.cx.int32(moved ? 3 : 1);
	}

	value engine::impl::n_set_text_value(const args& in)
	{
		static constexpr std::string_view types[] = {"text", "search", "tel", "password"};

		const element::ptr& el = in.argc > 1 ? arg_node_ref(in.cx, in[0]) : no_node();
		if(!el || el->tag() != _input_ || !in[1].local()->IsString()) return in.cx.int32(0);

		const char* type = attr_of(el.get(), "type");
		if(type && std::ranges::find(types, std::string_view(type)) == std::end(types)) return in.cx.int32(0);

		return n_set_field_value(in);
	}

	value engine::impl::n_field_selection(const args& in)
	{
		NODE_ARG(el, 0);
		auto ctl = control_of(el);
		if(!ctl) return value::null();

		const auto selection = field_selection(*ctl);
		return in.cx.array_of(selection.size(), [&](size_t i) { return in.cx.int32(selection[i]); });
	}

	value engine::impl::n_set_field_selection(const args& in)
	{
		NODE_ARG(el, 0);
		auto ctl = control_of(el);
		if(!ctl) return value();

		int32_t start = 0;
		int32_t end = 0;
		if(in.argc > 1) in.cx.to_int32(start, in[1]);
		if(in.argc > 2) in.cx.to_int32(end, in[2]);

		if(start < 0) start = 0;
		if(end < start) end = start;

		ctl->set_selection(byte_offset(ctl->value(), (size_t) start), byte_offset(ctl->value(), (size_t) end));

		if(connected(el))
		{
			self(in.cx)->doc->repaint_element(el);
			self(in.cx)->changed(false, true);
		}
		return value();
	}

	// execCommand('undo'/'redo') on a focused field: the field's own history, with its beforeinput and input
	value engine::impl::n_field_history(const args& in)
	{
		NODE_ARG(el, 0);
		auto ctl = control_of(el);
		if(!ctl || !ctl->is_text_field()) return value::boolean(false);

		const bool done = ctl->undo(in.argc > 1 && in.cx.to_bool(in[1]));
		if(done && connected(el))
		{
			self(in.cx)->doc->repaint_element(el);
			self(in.cx)->changed(true, true);
		}
		return value::boolean(done);
	}

	// text put into a field as the user's edit (a drop): an undo step, with beforeinput and input of inputType
	value engine::impl::n_field_insert(const args& in)
	{
		NODE_ARG(el, 0);
		auto ctl = control_of(el);
		if(!ctl || !ctl->is_text_field()) return value::boolean(false);

		std::string text = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		std::string type = in.argc > 2 ? in.cx.to_string(in[2]) : "insertText";

		// inputType is kept by pointer: one of the names the engine knows
		const char* input_type = type == "insertFromDrop" ? "insertFromDrop" : type == "insertFromPaste" ? "insertFromPaste" : "insertText";

		const bool done = ctl->insert_text(text, input_type);
		if(done && connected(el))
		{
			self(in.cx)->doc->repaint_element(el);
			self(in.cx)->changed(true, true);
		}

		return value::boolean(done);
	}

	value engine::impl::n_focus(const args& in)
	{
		impl* m = self(in.cx);
		element::ptr el = in.argc > 0 && !in[0].is_nullish() ? arg_node(in.cx, in[0]) : nullptr;
		if(el && !connected(el)) return value();

		// already there: nothing to do, not even a layout (TodoMVC focuses its field on every render)
		if(el && el == m->doc->focused() && m->root_frame->focus_frame == m) return value::boolean(true);

		// apply pending styles first, or set_focus takes them for focus restyles
		if(el || m->doc->focused()) m->ensure_layout();
		if(el && !m->doc->can_focus(el)) return value();

		// blur() of the <iframe> the focus is in: it comes back to this frame first
		if(!el)
		{
			impl* f = m->root_frame->focus_frame;
			if(f && f != m && m->contains_frame(f)) m->move_frame_focus(m);
		}

		m->script_focus(el);
		return value();
	}

	// window.focus()
	value engine::impl::n_focus_window(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->window_detached) m->move_frame_focus(m);
		return value();
	}

	// document.hasFocus(): the focus is in this frame or one inside it
	value engine::impl::n_has_focus(const args& in)
	{
		impl* m = self(in.cx);
		return in.cx.boolean(!m->window_detached && m->contains_frame(m->root_frame->focus_frame));
	}

	// el.focus() (null: blur) once styles are applied and el can have the focus
	void engine::impl::script_focus(const element::ptr& el)
	{
		element::ptr old = doc->focused();
		position old_caret = doc->has_caret() ? doc->caret_box() : position();
		html::document* d = doc.get();

		if(d->set_focus(el, false, [d](const position& box) { d->add_paint_box(box); }, true))
		{
			if(old && connected(old)) d->repaint_element(old);
			if(el && connected(el)) d->repaint_element(el);

			if(old_caret.width > 0_px || old_caret.height > 0_px)
			{
				d->add_paint_box(position(old_caret.x - 2_px, old_caret.y - 2_px, old_caret.width + 4_px, old_caret.height + 4_px));
			}

			changed(false, true);
		}
	}

	// the task document::check_focus asked for (engine::focus_unfocusable): the focused element that could no
	// longer have the focus loses it now, with blur and focusout, unless a script made it focusable again
	void engine::impl::fix_focus()
	{
		if(!doc || !doc->take_focus_check()) return;

		ensure_layout();
		element::ptr el = doc->focused();
		if(el && !doc->can_focus(el)) script_focus(nullptr);
	}

	// the focused element is about to leave the document (blurRemoved, 01-core.js); true: no events
	value engine::impl::n_blur_removed(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc->focused()) return value();

		m->doc->blur_removed(in.argc > 0 && in.cx.to_bool(in[0]));
		m->changed(false, true);
		return value();
	}

	value engine::impl::n_can_focus(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		m->ensure_layout();
		return in.cx.boolean(m->doc->can_focus(el));
	}

	// a click's default action
	// Whether a click on the element does something of its own (element::on_click). A page's own button does nothing, and
	// reporting a change for it would lay the whole page out.
	bool engine::impl::click_acts(const element* el)
	{
		for(const element* e = el; e && !e->is_root(); e = e->parent_ptr())
		{
			if(dynamic_cast<const el_anchor*>(e)) return e->link_href() != nullptr;

			const auto tag = e->tag();
			if(dynamic_cast<const el_control*>(e)) return tag != _button_;
			if(tag == _label_ || tag == _summary_) return true;
			if(tag != _button_) continue;

			const char* type = e->get_attr("type");
			if(type && !_stricmp(type, "button")) return false;
			if(e->get_attr("form")) return true;

			const element* p = e->parent_ptr();
			while(p && p->tag() != _form_)
				p = p->parent_ptr();
			return p != nullptr;
		}

		return false;
	}

	value engine::impl::n_activate(const args& in)
	{
		NODE_ARG(el, 0);
		if(!click_acts(el.get())) return value();

		impl* m = self(in.cx);
		el->on_click();
		m->changed(true);
		return value();
	}

	value engine::impl::n_active_element(const args& in)
	{
		impl* m = self(in.cx);
		const auto& el = m->doc->focused();
		if(el) return m->wrap(el);

		// with no element focused here, the <iframe> the focus is in
		impl* f = m->root_frame->focus_frame;
		if(!f || f == m || !m->contains_frame(f)) return value::null();

		while(f->parent_frame != m)
			f = f->parent_frame;

		auto owner = f->frame_element.lock();
		return owner && connected(owner) ? m->wrap(owner) : value::null();
	}

	value engine::impl::n_submit_form(const args& in)
	{
		NODE_ARG(form, 0);
		impl* m = self(in.cx);
		if(m->forms_blocked()) return value();

		element::ptr submitter = in.argc > 1 && !in[1].is_null() && !in[1].is_undefined() ? arg_node(in.cx, in[1]) : nullptr;
		m->doc->submit_form(form, submitter);
		return value();
	}

	value engine::impl::n_is_checked(const args& in)
	{
		NODE_ARG(el, 0);
		const html_tag* tag = el->as_html_tag();
		return in.cx.boolean(tag && tag->checked());
	}

	value engine::impl::n_set_checked(const args& in)
	{
		NODE_ARG(el, 0);
		if(auto ctl = control_of(el))
		{
			for(const auto& changed : ctl->change_checked(in.argc > 1 && in.cx.to_bool(in[1])))
				attr_changed_now(in.cx, changed, "checked", "", "");
		}
		else if(auto option = el->tag() == _option_ ? dynamic_cast<el_option*>(el.get()) : nullptr)
		{
			option->change_selected(in.argc > 1 && in.cx.to_bool(in[1]));
			changed_options(in.cx);
		}
		return value();
	}

	void engine::impl::changed_options(const context& cx)
	{
		impl* m = self(cx);
		if(!m->doc) return;

		for(const auto& option : m->doc->take_changed_options())
			attr_changed_now(cx, option, "selected", "", "");
	}

	// lh.selectedIndex(select)
	value engine::impl::n_selected_index(const args& in)
	{
		NODE_ARG(el, 0);
		auto ctl = control_of(el);
		return in.cx.int32(ctl ? ctl->selected_index() : -1);
	}

	// lh.selectAt(select, index): that option alone, or none
	value engine::impl::n_select_at(const args& in)
	{
		NODE_ARG(el, 0);
		auto ctl = control_of(el);
		if(!ctl || !ctl->is_select()) return value();

		ctl->select_at(in.argc > 1 ? in.cx.to_int32(in[1]) : -1);
		changed_options(in.cx);
		return value();
	}

	value engine::impl::n_doctype(const args& in)
	{
		const auto& own = self(in.cx)->doc;
		if(!own) return value::null();

		const auto doc = in.argc > 0 ? document::parse(in.cx.to_string(in[0]), own->container()) : own;
		const auto& type = doc->doctype();
		if(!type) return value::null();

		value ret = in.cx.array();
		in.cx.set_index(ret, 0, in.cx.str(type->name));
		in.cx.set_index(ret, 1, in.cx.str(type->public_id));
		in.cx.set_index(ret, 2, in.cx.str(type->system_id));
		return ret;
	}

	value engine::impl::n_reset_form(const args& in)
	{
		NODE_ARG(form, 0);
		impl* m = self(in.cx);
		m->doc->reset_form(form);
		m->changed(true);
		return value();
	}

	value engine::impl::n_selection_text(const args& in)
	{
		impl* m = self(in.cx);
		return in.cx.str(m->doc->selection_text());
	}

	value engine::impl::n_cookies(const args& in)
	{
		impl* m = self(in.cx);
		if(m->sandboxed(sb_same_origin)) return in.cx.str("");
		return in.cx.str(m->h->get_cookies(m->url));
	}

	value engine::impl::n_set_cookie(const args& in)
	{
		impl* m = self(in.cx);
		if(m->sandboxed(sb_same_origin)) return value();

		m->h->set_cookie(m->url, in.argc > 0 ? in.cx.to_string(in[0]) : "");
		return value();
	}

	value engine::impl::n_scroll_element(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		double x = 0;
		double y = 0;
		if(in.argc > 1) in.cx.to_number(x, in[1]);
		if(in.argc > 2) in.cx.to_number(y, in[2]);

		m->ensure_layout();
		if(auto ri = render_of(m, el))
		{
			if(ri->get_scroll_view())
			{
				// to whole device pixels
				const double dpr = el->device_pixel_ratio();
				x = std::round(x * dpr) / dpr;
				y = std::round(y * dpr) / dpr;

				ri->h_scroll(pixel_t((float) x) - ri->get_scroll_left());
				ri->v_scroll(pixel_t((float) y) - ri->get_scroll_top());

				// scripts read scroll-driven animations right away
				bool timelines = m->doc->scrolled();
				if(timelines) m->doc->update_animations([](const position&) {});

				m->doc->paint_changed();
				if(!timelines) m->doc->repaint_element(el);
				m->changed(false, !timelines);
			}
		}

		return value();
	}
} // namespace yurba::html::js
