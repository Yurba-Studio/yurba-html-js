#include "js_engine_impl.h"
#include "js_codes.h"

namespace yurba::html::js
{
	value engine::impl::n_element_from_point(const args& in)
	{
		impl* m = self(in.cx);
		double v[4] = {0, 0, 0, 0};
		for(int i = 0; i < 4 && i < in.argc; i++)
			in.cx.to_number(v[i], in[i]);

		m->ensure_layout();
		auto root = m->doc->root_render();
		if(!root) return value::null();

		// even a box transformed out there isn't hit outside the viewport
		{
			position vp;
			m->doc->container()->get_viewport(vp);
			if(v[2] < 0 || v[3] < 0 || v[2] >= (float) vp.width || v[3] >= (float) vp.height) return value::null();
		}

		auto el =
			root->get_element_by_point(pixel_t((float) v[0]), pixel_t((float) v[1]), pixel_t((float) v[2]), pixel_t((float) v[3]), nullptr);

		while(el && (hidden(el) || el->is_text()))
			el = el->parent();

		// a viewport point below the content belongs to the root element
		if(!el)
		{
			position vp;
			m->doc->container()->get_viewport(vp);
			if(v[2] >= 0 && v[3] >= 0 && v[2] < (float) vp.width && v[3] < (float) vp.height) el = m->doc->root();
		}

		return m->wrap(el);
	}

	const media_features& engine::impl::match_features()
	{
		auto& c = media_matches;
		position vp;
		doc->container()->get_viewport(vp);
		const auto& dm = doc->media();
		const auto now = std::chrono::steady_clock::now();

		if(c.width != (float) vp.width || c.height != (float) vp.height || c.doc_width != dm.width.value() ||
		   c.doc_height != dm.height.value() || c.resolution != dm.resolution.value() || c.type != (int) dm.type ||
		   now - c.taken > std::chrono::seconds(1))
		{
			doc->container()->get_media_features(c.features);
			c.width = (float) vp.width;
			c.height = (float) vp.height;
			c.doc_width = dm.width.value();
			c.doc_height = dm.height.value();
			c.resolution = dm.resolution.value();
			c.type = (int) dm.type;
			c.taken = now;
		}

		return c.features;
	}

	value engine::impl::n_match_media(const args& in)
	{
		impl* m = self(in.cx);
		std::string query = in.argc > 0 ? in.cx.to_string(in[0]) : "";

		auto& cache = m->media_matches.queries;
		auto it = cache.find(query);

		if(it == cache.end())
		{
			std::string text = query;
			if(trim(text).empty()) return value::boolean(true);

			// pages build queries from numbers (widths of their own): the set stays small, but not bounded
			if(cache.size() >= 256) cache.clear();

			media_query_list_list list;
			list.add(parse_media_query_list(text, m->doc));
			it = cache.emplace(query, std::move(list)).first;
		}

		it->second.apply_media_features(m->match_features());
		return in.cx.boolean(it->second.is_used());
	}

	value engine::impl::n_supports(const args& in)
	{
		impl* m = self(in.cx);
		return in.cx.boolean(supports_condition(in.argc > 0 ? in.cx.to_string(in[0]) : "", m->doc->container()));
	}

	// "" on success, otherwise the DOMException name
	value engine::impl::n_register_property(const args& in)
	{
		impl* m = self(in.cx);
		std::string name = in.argc > 0 ? in.cx.to_string(in[0]) : "";
		std::string syntax = in.argc > 1 ? in.cx.to_string(in[1]) : "*";
		bool inherit = in.argc > 2 && in.cx.to_bool(in[2]);
		bool has_initial = in.argc > 3 && !in[3].is_undefined();

		if(name.size() < 3 || !name.starts_with("--")) return in.cx.str("SyntaxError");

		registered_property prop;
		prop.inherits = inherit;

		if(!parse_property_syntax(syntax, prop.kind)) return in.cx.str("SyntaxError");
		if(has_initial) prop.initial = normalize(in.cx.to_string(in[3]), f_componentize | f_remove_whitespace);

		if(prop.kind != registered_property::k_any)
		{
			typed_value v;
			if(prop.initial.empty() || !parse_typed_value(prop.initial, prop.kind, v, nullptr, font_metrics()))
			{
				return in.cx.str("SyntaxError");
			}
		}

		if(!m->doc->register_property(_id(name), prop, false)) return in.cx.str("InvalidModificationError");

		if(auto root = m->doc->root()) m->doc->refresh_style(root, true);
		m->changed(true);
		return in.cx.str("");
	}

	value engine::impl::n_ensure_layout(const args& in)
	{
		self(in.cx)->ensure_layout();
		return value();
	}

	// [width, height, scrollX, scrollY, dpr, document width, height, innerWidth, innerHeight]
	// (layout, node): of the page the node is in, else of this one
	value engine::impl::n_viewport(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc > 1)
		{
			if(const element::ptr el = arg_node(in.cx, in[1])) m = m->engine_of(el);
		}

		// scroll anchoring adjusts the scroll position during layout
		// the page's clientWidth needs none, but before the first frame it tells which styles were seen (note_layout_read)
		if(in.argc < 1 || in.cx.to_bool(in[0]) || (in.argc > 1 && !m->doc->drawn())) m->ensure_layout(true, true);

		position vp;
		m->doc->container()->get_viewport(vp);

		double sx = 0;
		double sy = 0;
		m->h->get_scroll(sx, sy);

		const auto& mf = m->doc->media();
		double v[9] = {(float) vp.width,
		               (float) vp.height,
		               sx,
		               sy,
		               m->h->device_pixel_ratio(),
		               (float) m->doc->width(),
		               (float) m->doc->height(),
		               (float) (vp.width + mf.scrollbar_width),
		               (float) (vp.height + mf.scrollbar_height)};

		value arr = in.cx.array();
		for(uint32_t i = 0; i < 9; i++)
			in.cx.set_index(arr, i, in.cx.num(v[i]));
		return arr;
	}

	// innerWidth (0) / innerHeight (1) without viewport(), which also asks the host for the scroll; pages read them
	// in loops
	value engine::impl::n_inner_size(const args& in)
	{
		impl* m = self(in.cx);
		int32_t axis = 0;
		if(in.argc > 0) in.cx.to_int32(axis, in[0]);

		position vp;
		m->doc->container()->get_viewport(vp);
		const auto& mf = m->doc->media();

		return in.cx.num(std::floor(axis ? (float) (vp.height + mf.scrollbar_height) : (float) (vp.width + mf.scrollbar_width)));
	}

	value engine::impl::n_screen(const args& in)
	{
		impl* m = self(in.cx);
		double v[6] = {};
		if(!m->h->screen_info(v)) return value::null();

		value arr = in.cx.array();
		for(uint32_t i = 0; i < 6; i++)
			in.cx.set_index(arr, i, in.cx.num(v[i]));
		return arr;
	}

	value engine::impl::n_window_rect(const args& in)
	{
		impl* m = self(in.cx);
		double v[6] = {};
		if(!m->h->window_rect(v)) return value::null();

		value arr = in.cx.array();
		for(uint32_t i = 0; i < 6; i++)
			in.cx.set_index(arr, i, in.cx.num(v[i]));
		return arr;
	}

	value engine::impl::n_permission(const args& in)
	{
		impl* m = self(in.cx);
		std::string name = in.argc > 0 ? in.cx.to_string(in[0]) : "";
		bool request = in.argc > 1 && in.cx.to_bool(in[1]);

		if(m->page_origin() == "null") return in.cx.int32(2);
		return in.cx.int32(m->h->permission(name, request));
	}

	// (notify_call, id, title, body)
	value engine::impl::n_notify(const args& in)
	{
		impl* m = self(in.cx);
		int32_t op = 0;
		double id = 0;
		if(in.argc > 0) in.cx.to_int32(op, in[0]);
		if(in.argc > 1) in.cx.to_number(id, in[1]);

		if(static_cast<notify_call>(op) == notify_call::show)
			m->h->notification_show(int_of<uint64_t>(id), in.argc > 2 ? in.cx.to_string(in[2]) : "",
			                        in.argc > 3 ? in.cx.to_string(in[3]) : "");
		else
			m->h->notification_close(int_of<uint64_t>(id));

		return value();
	}

	value engine::impl::n_geolocation(const args& in)
	{
		impl* m = self(in.cx);
		// asked here again: a page can replace the promise methods the script side waits for the permission with
		if(m->page_origin() == "null" || m->h->permission("geolocation", false) != 1) return value::boolean(false);

		double id = 0;
		if(in.argc > 0) in.cx.to_number(id, in[0]);
		return in.cx.boolean(m->h->geolocation_request(int_of<uint64_t>(id), in.argc > 1 && in.cx.to_bool(in[1])));
	}

	// webauthn(webauthn_call, id, arg): a request (arg: its JSON) answers true if the host took it; pick tells the
	// host the user focused the passkey field of a pending conditional request (arg: the element)
	value engine::impl::n_webauthn(const args& in)
	{
		impl* m = self(in.cx);
		int32_t op = 0;
		double id = 0;
		if(in.argc > 0) in.cx.to_int32(op, in[0]);
		if(in.argc > 1) in.cx.to_number(id, in[1]);

		const auto call = static_cast<webauthn_call>(op);
		uint64_t key = int_of<uint64_t>(id);

		if(call == webauthn_call::cancel)
		{
			if(m->webauthn_pending.erase(key)) m->h->webauthn_cancel(key);
			return value();
		}

		if(call == webauthn_call::pick)
		{
			NODE_ARG(el, 2);
			if(!m->webauthn_pending.contains(key)) return value();

			double r[4];
			element_rect(m, el, false, r);

			m->h->webauthn_pick(key, r[0], r[1], r[2], r[3]);
			return value();
		}

		std::string json = in.argc > 2 ? in.cx.to_string(in[2]) : std::string();
		// the host can't see a sandboxed frame's opaque origin
		bool ok = m->h->webauthn_request(key, json, m->page_origin() == "null");
		if(ok) m->webauthn_pending.insert(key);
		return in.cx.boolean(ok);
	}

	value engine::impl::n_view_transition(const args& in)
	{
		impl* m = self(in.cx);
		int32_t op = 0;
		double ms = 0;
		if(in.argc > 0) in.cx.to_int32(op, in[0]);
		if(in.argc > 1) in.cx.to_number(ms, in[1]);

		if(op == 1) m->ensure_layout();
		m->h->view_transition(op, ms);
		return value();
	}

	value engine::impl::n_scroll_to(const args& in)
	{
		impl* m = self(in.cx);
		double x = 0;
		double y = 0;
		if(in.argc > 0) in.cx.to_number(x, in[0]);
		if(in.argc > 1) in.cx.to_number(y, in[1]);

		m->h->scroll_to(x, y);
		return value();
	}

	value engine::impl::n_log(const args& in)
	{
		impl* m = self(in.cx);
		int32_t level = 0;
		if(in.argc > 0) in.cx.to_int32(level, in[0]);

		std::string text = in.argc > 1 ? in.cx.to_string(in[1]) : "";

		if(in.argc > 2 && in[2].is_string())
		{
			m->h->console_message_ex((console_level) std::clamp(level, 0, 4), text, in.cx.to_string(in[2]));
		}
		else
		{
			m->h->console_message((console_level) std::clamp(level, 0, 4), text);
		}

		return value();
	}

	value engine::impl::n_dt_node_id(const args& in)
	{
		impl* m = self(in.cx);
		element::ptr el = in.argc > 0 ? m->unwrap(in[0]) : nullptr;
		return in.cx.int32(el ? m->h->devtools_node_id(el) : 0);
	}

	value engine::impl::n_dt_node(const args& in)
	{
		impl* m = self(in.cx);
		int32_t id = 0;
		if(in.argc > 0) in.cx.to_int32(id, in[0]);

		element::ptr el = id ? m->h->devtools_node(id) : nullptr;
		return el ? m->wrap(el) : value::null();
	}

	// a global script, so console let/const persist; async returns a promise of {value}
	value engine::impl::n_dt_eval(const args& in)
	{
		std::string code = in.argc > 0 ? in.cx.to_string(in[0]) : "";
		bool async = in.argc > 1 && in.cx.to_bool(in[1]);
		return self(in.cx)->rt->eval_console(in.cx, code, async);
	}

	// (idb_call, database, ...): write takes parts, removed names and a generation, load_part a name.
	// A write that names the generation its caller read answers the new one, or 0 if that one is outdated.
	value engine::impl::n_idb(const args& in)
	{
		impl* m = self(in.cx);
		int32_t op = 0;
		if(in.argc > 0) in.cx.to_int32(op, in[0]);

		std::string origin = m->page_origin();
		if(origin == "null") return in.cx.throw_type_error("The document has an opaque origin: no IndexedDB");

		std::string db = in.argc > 1 ? in.cx.to_string(in[1]) : "";

		switch(static_cast<idb_call>(op))
		{
		case idb_call::load:
		{
			std::map<std::string, std::string> parts;
			if(!idb_store::load(origin, db, parts)) return value::null();

			value obj = in.cx.object();
			for(const auto& [name, data] : parts)
			{
				if(name.empty()) continue;
				in.cx.set(obj, name.c_str(), in.cx.array_buffer(data));
			}
			return obj;
		}
		case idb_call::write:
		{
			std::map<std::string, std::string> parts;
			std::vector<std::string> removed;
			if(in.argc > 2 && in[2].is_object())
			{
				value obj = in[2];
				std::vector<std::string> keys;
				if(in.cx.own_keys(obj, keys))
				{
					for(const auto& key : keys)
					{
						value v = in.cx.get(obj, key.c_str());
						if(v.is_exception()) return v;

						bool threw = false;
						parts[key] = bytes_of(in.cx, v, &threw);
						if(threw) return value::exception();
					}
				}
			}

			if(in.argc > 3 && in[3].is_array())
			{
				int64_t len = in.cx.length(in[3]);
				for(int64_t i = 0; i < len; i++)
				{
					value v = in.cx.get_index(in[3], (uint32_t) i);
					removed.push_back(in.cx.to_string(v));
				}
			}

			if(in.argc > 4 && in[4].is_number())
			{
				const uint64_t expected = int_of<uint64_t>(num_arg(in, 4));
				return in.cx.num((double) idb_store::write_if(origin, db, parts, removed, expected));
			}

			idb_store::write(origin, db, parts, removed);
			return value();
		}
		case idb_call::remove:
			idb_store::drop(origin, db);
			return value();
		case idb_call::load_part:
		{
			std::string data;
			if(in.argc < 3 || !idb_store::load_part(origin, db, in.cx.to_string(in[2]), data)) return value::null();
			return in.cx.array_buffer(data);
		}
		case idb_call::names:
		{
			value arr = in.cx.array();
			uint32_t i = 0;
			for(const auto& n : idb_store::names(origin))
				in.cx.set_index(arr, i++, in.cx.str(n.data(), n.size()));
			return arr;
		}
		case idb_call::generation:
		default:
			return in.cx.num((double) idb_store::generation(origin, db));
		}
	}

	// lockAcquire(db, items, flags, client): a database's name for a scope of it, null for navigator.locks; items: "s"
	// (shared) or "x" (exclusive) and the name; flags: 1 if available, 2 steal. [ticket, outcome, generation]; an outcome
	// of 0 comes later as the "lock" hook.
	value engine::impl::n_lock_acquire(const args& in)
	{
		impl* m = self(in.cx);

		lock_store::request r;
		r.origin = m->page_origin();
		if(r.origin == "null") return in.cx.throw_type_error("The document has an opaque origin: no locks");
		// nobody would give them back
		if(m->detached) return in.cx.throw_type_error("The document is not active: no locks");

		r.idb = in.argc > 0 && in[0].is_string();
		if(r.idb) r.db = in.cx.to_string(in[0]);

		const int64_t n = in.argc > 1 && in[1].is_array() ? in.cx.length(in[1]) : 0;
		for(int64_t i = 0; i < n; i++)
		{
			const std::string item = in.cx.to_string(in.cx.get_index(in[1], (uint32_t) i));
			if(!item.empty()) r.items[item.substr(1)] = item[0] == 'x';
		}

		const int32_t flags = int_arg(in, 2);
		r.if_available = (flags & 1) != 0;
		r.steal = (flags & 2) != 0;
		if(in.argc > 3 && in[3].is_string()) r.client = in.cx.to_string(in[3]);

		const uint64_t ticket = lock_store::new_ticket();
		std::weak_ptr<net_inbox> inbox = m->inbox;

		const lock_store::answer a = lock_store::acquire(ticket, std::move(r),
		                                                 [inbox, ticket](lock_store::outcome what, uint64_t generation)
		                                                 {
															 auto box = inbox.lock();
															 if(!box) return;

															 net_event e;
															 e.kind = net_event::k_lock;
															 e.lock = ticket;
															 e.code = (int) what;
															 e.generation = generation;
															 box->push(std::move(e));
														 });

		if(a.what != lock_store::outcome::unavailable) m->locks.insert(ticket);
		if(a.what == lock_store::outcome::waiting) m->waiting_locks.insert(ticket);

		value ret = in.cx.array();
		in.cx.set_index(ret, 0, in.cx.num((double) ticket));
		in.cx.set_index(ret, 1, in.cx.int32((int32_t) a.what));
		in.cx.set_index(ret, 2, in.cx.num((double) a.generation));
		return ret;
	}

	value engine::impl::n_lock_release(const args& in)
	{
		impl* m = self(in.cx);
		const uint64_t ticket = int_of<uint64_t>(num_arg(in, 0));
		m->waiting_locks.erase(ticket);
		if(m->locks.erase(ticket)) lock_store::release(ticket);
		return value();
	}

	// the origin's navigator.locks: [held, name, exclusive, client, ...]
	value engine::impl::n_lock_query(const args& in)
	{
		impl* m = self(in.cx);
		const std::string origin = m->page_origin();
		if(origin == "null") return in.cx.throw_type_error("The document has an opaque origin: no locks");

		value ret = in.cx.array();
		uint32_t i = 0;
		for(const auto& l : lock_store::query(origin))
		{
			in.cx.set_index(ret, i++, in.cx.boolean(l.held));
			in.cx.set_index(ret, i++, in.cx.str(l.name));
			in.cx.set_index(ret, i++, in.cx.boolean(l.exclusive));
			in.cx.set_index(ret, i++, in.cx.str(l.client));
		}
		return ret;
	}

	// storage(storage_call, session, key, value); set answers false over quota
	value engine::impl::n_storage(const args& in)
	{
		impl* m = self(in.cx);
		int op = 0;
		if(in.argc > 0) in.cx.to_int32(op, in[0]);
		bool session = in.argc > 1 && in.cx.to_bool(in[1]);

		std::string origin = m->page_origin();
		if(origin == "null") return in.cx.throw_type_error("The document has an opaque origin: no storage");

		uint64_t tab = 0;
		if(session)
		{
			tab = m->h->tab_id();
			if(!tab) tab = (uint64_t) (uintptr_t) m | 1;
		}

		std::string key = in.argc > 2 ? in.cx.to_string(in[2]) : "";

		switch(static_cast<storage_call>(op))
		{
		case storage_call::get:
		{
			std::string value;
			if(!web_storage::get(tab, origin, key, value)) return value::null();
			return in.cx.str(value.data(), value.size());
		}
		case storage_call::set:
			return in.cx.boolean(web_storage::set(tab, origin, key, in.argc > 3 ? in.cx.to_string(in[3]) : ""));
		case storage_call::remove:
			web_storage::remove(tab, origin, key);
			return value();
		case storage_call::clear:
			web_storage::clear(tab, origin);
			return value();
		case storage_call::keys:
		default:
		{
			value arr = in.cx.array();
			uint32_t i = 0;
			for(const auto& k : web_storage::keys(tab, origin))
				in.cx.set_index(arr, i++, in.cx.str(k.data(), k.size()));
			return arr;
		}
		}
	}

	value engine::impl::n_tz_canonical(const args& in)
	{
		std::string name = time_zone::canonical(in.argc > 0 ? in.cx.to_string(in[0]) : "");
		return name.empty() ? value::null() : in.cx.str(name.data(), name.size());
	}

	value engine::impl::n_tz_offset(const args& in)
	{
		double ms = 0;
		if(in.argc > 1) in.cx.to_number(ms, in[1]);
		return in.cx.num(time_zone::offset_minutes(in.argc > 0 ? in.cx.to_string(in[0]) : "", ms));
	}

	value engine::impl::n_tz_name(const args& in)
	{
		double ms = 0;
		if(in.argc > 1) in.cx.to_number(ms, in[1]);

		std::string name = time_zone::display_name(in.argc > 0 ? in.cx.to_string(in[0]) : "", ms, in.argc > 2 && in.cx.to_bool(in[2]),
		                                           in.argc > 3 ? in.cx.to_string(in[3]) : "en", in.argc > 4 && in.cx.to_bool(in[4]));
		return in.cx.str(name.data(), name.size());
	}

	// not subject to the page's CSP, like the console itself
	value engine::impl::n_dt_compiles(const args& in)
	{
		std::string code = in.argc > 0 ? in.cx.to_string(in[0]) : "";
		return in.cx.boolean(in.cx.compiles(code, "<console>"));
	}

	value engine::impl::n_dt_promise(const args& in)
	{
		if(in.argc < 1 || !in[0].is_promise()) return value::null();

		int state = in.cx.promise_state(in[0]);

		value arr = in.cx.array();
		in.cx.set_index(arr, 0, in.cx.int32(state));
		in.cx.set_index(arr, 1, state == 0 ? value() : in.cx.promise_result(in[0]));
		return arr;
	}

	value engine::impl::n_dt_event(const args& in)
	{
		if(in.argc > 0) self(in.cx)->h->devtools_event(in.cx.to_string(in[0]));
		return value();
	}

	value engine::impl::n_dt_send(const args& in)
	{
		if(in.argc > 0) self(in.cx)->h->devtools_send(in.cx.to_string(in[0]));
		return value();
	}

	value engine::impl::n_dt_command(const args& in)
	{
		impl* m = self(in.cx);
		m->h->devtools_command(in.argc > 0 ? in.cx.to_string(in[0]) : "", in.argc > 1 ? in.cx.to_string(in[1]) : "");
		return value();
	}

	value engine::impl::n_embed_send(const args& in)
	{
		impl* m = self(in.cx);
		m->h->embed_message(in.argc > 0 ? in.cx.to_string(in[0]) : "", in.argc > 1 ? in.cx.to_string(in[1]) : "");
		return value();
	}

	value engine::impl::n_embed_request(const args& in)
	{
		static std::atomic<uint64_t> last_id{0};
		impl* m = self(in.cx);
		uint64_t id = ++last_id;
		m->h->embed_request(id, in.argc > 0 ? in.cx.to_string(in[0]) : "", in.argc > 1 ? in.cx.to_string(in[1]) : "");
		return in.cx.num((double) id);
	}

	bool engine::impl::modals_blocked(const char* name) const
	{
		if(!sandboxed(sb_modals)) return false;
		h->console_message(console_error, std::string("Ignored call to '") + name +
		                                      "()'. The document is sandboxed, and the 'allow-modals' keyword is not set.");
		return true;
	}

	value engine::impl::n_alert(const args& in)
	{
		impl* m = self(in.cx);
		if(m->modals_blocked("alert")) return value();
		m->h->alert(in.argc > 0 ? in.cx.to_string(in[0]) : "");
		return value();
	}

	value engine::impl::n_confirm(const args& in)
	{
		impl* m = self(in.cx);
		if(m->modals_blocked("confirm")) return value::boolean(false);
		if(in.argc > 1 && in[1].is_string()) return in.cx.boolean(m->h->confirm_action(in.cx.to_string(in[0]), in.cx.to_string(in[1])));
		return in.cx.boolean(m->h->confirm(in.argc > 0 ? in.cx.to_string(in[0]) : ""));
	}

	value engine::impl::n_prompt(const args& in)
	{
		impl* m = self(in.cx);
		if(m->modals_blocked("prompt")) return value::null();

		std::string result;
		if(!m->h->prompt(in.argc > 0 ? in.cx.to_string(in[0]) : "", in.argc > 1 ? in.cx.to_string(in[1]) : "", result))
			return value::null();

		return in.cx.str(result.data(), result.size());
	}

	// the scripts check for a user gesture
	value engine::impl::n_open_window(const args& in)
	{
		impl* m = self(in.cx);
		std::string url = in.argc > 0 ? in.cx.to_string(in[0]) : "";
		std::string scheme = cors::lower(cors::scheme_of(url));
		if(scheme != "http" && scheme != "https") return in.cx.num(0);

		if(m->sandboxed(sb_popups))
		{
			m->h->console_message(
				console_error,
				"Blocked opening '" + url +
					"' in a new window because the request was made in a sandboxed frame whose 'allow-popups' permission is not set.");
			return in.cx.num(0);
		}

		// name: the new window's (window.open() first looks for an open one of that name, windowOp find)
		std::string name = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		bool opener = in.argc > 2 && in.cx.to_bool(in[2]);

		uint64_t token = 0;
		if(opener)
		{
			std::lock_guard<std::mutex> guard(g_windows_lock);
			token = g_window_next++;
			window_entry& w = g_windows[token];
			w.opener = m->inbox;
			w.opener_origin = m->page_origin();
			w.opener_tab = m->h->tab_id();
			w.name = name;
		}

		m->h->open_window(url, token);
		return in.cx.num(opener ? (double) token : -1);
	}

	// what the opener's WindowProxy does: post, closed, close, navigate (op), with the window's token; find: the
	// token of an open window of that name this tab opened, 0 if none
	value engine::impl::n_window_op(const args& in)
	{
		impl* m = self(in.cx);
		std::string op = in.argc > 0 ? in.cx.to_string(in[0]) : "";
		uint64_t token = in.argc > 1 ? (uint64_t) in.cx.to_number(in[1]) : 0;

		std::shared_ptr<net_inbox> box;
		std::string origin; // of the document whose inbox is box
		{
			std::lock_guard<std::mutex> guard(g_windows_lock);
			if(op == "find")
			{
				std::string name = in.argc > 2 ? in.cx.to_string(in[2]) : "";
				for(const auto& [t, w] : g_windows)
				{
					if(!name.empty() && w.name == name && w.opener_tab == m->h->tab_id()) return in.cx.num((double) t);
				}
				return in.cx.num(0);
			}

			auto it = g_windows.find(token);
			if(op == "closed") return value::boolean(it == g_windows.end());
			if(it == g_windows.end()) return value();

			box = it->second.inbox.lock();
			origin = it->second.origin;
		}

		if(!box) return value(); // between documents: what is sent then is lost, as in Chrome's initial about:blank

		net_event e;
		e.kind = net_event::k_window;
		e.number = (double) token;

		if(op == "post")
		{
			// the target origin is checked against the document that is there now
			std::string target = in.argc > 3 ? in.cx.to_string(in[3]) : "*";
			if(target != "*" && target != origin) return value();

			e.op = window_to_opened;
			e.data = in.argc > 2 ? bytes_of(in.cx, in[2]) : std::string();
			e.text = m->page_origin();
		}
		else if(op == "close")
		{
			e.op = window_close;
		}
		else if(op == "navigate")
		{
			std::string url = in.argc > 2 ? in.cx.to_string(in[2]) : "";
			// The document there resolves the URL and runs a javascript: one, so one of another origin must not get it.
			// What the URL parser would strip or skip (spaces, tabs) is no scheme here.
			std::string scheme = cors::scheme_of(url);
			if(scheme.empty() || scheme.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789+-.") != std::string::npos) return value();
			if(scheme == "javascript" && (origin == "null" || origin != m->page_origin())) return value();

			e.op = window_navigate;
			e.data = std::move(url);
			e.text = m->url;
		}
		else
		{
			return value();
		}

		box->push(std::move(e));
		return value();
	}

	// The window a script opened, as its document starts: the document becomes the one messages reach, and its
	// opener's origin and the window's name come back ([origin, name]); null if no script opened it or the opener
	// is gone.
	value engine::impl::n_window_opener(const args& in)
	{
		impl* m = self(in.cx);
		uint64_t token = m->parent_frame ? 0 : m->h->opened_window();
		if(!token) return value::null();

		std::lock_guard<std::mutex> guard(g_windows_lock);
		auto it = g_windows.find(token);
		if(it == g_windows.end()) return value::null();

		window_entry& w = it->second;
		w.inbox = m->inbox;
		w.origin = m->page_origin();
		w.tab = m->h->tab_id();

		if(w.opener.expired()) return value::null();

		value arr = in.cx.array();
		in.cx.set_index(arr, 0, in.cx.str(w.opener_origin));
		in.cx.set_index(arr, 1, in.cx.str(w.name));
		return arr;
	}

	// what window.opener does: post (bytes, target origin), closed
	value engine::impl::n_opener_op(const args& in)
	{
		impl* m = self(in.cx);
		std::string op = in.argc > 0 ? in.cx.to_string(in[0]) : "";
		uint64_t token = m->parent_frame ? 0 : m->h->opened_window();

		std::shared_ptr<net_inbox> box;
		std::string origin;
		{
			std::lock_guard<std::mutex> guard(g_windows_lock);
			auto it = g_windows.find(token);
			if(it != g_windows.end())
			{
				box = it->second.opener.lock();
				origin = it->second.opener_origin;
			}
		}

		if(op == "closed") return value::boolean(!box);
		if(op != "post" || !box) return value();

		std::string target = in.argc > 2 ? in.cx.to_string(in[2]) : "*";
		if(target != "*" && target != origin) return value();

		net_event e;
		e.kind = net_event::k_window;
		e.op = window_to_opener;
		e.number = (double) token;
		e.data = in.argc > 1 ? bytes_of(in.cx, in[1]) : std::string();
		e.text = m->page_origin();

		box->push(std::move(e));
		return value();
	}

	// window.close(): only a window a script opened closes, as in Chrome
	value engine::impl::n_close_window(const args& in)
	{
		impl* m = self(in.cx);
		if(m->parent_frame || !m->h->opened_window()) return value::boolean(false);

		m->h->close_window();
		return value::boolean(true);
	}

	value engine::impl::n_download(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 2) return value();
		if(m->sandboxed(sb_downloads)) return value();

		std::string url = in.cx.to_string(in[0]);
		std::string name = in.cx.to_string(in[1]);

		if(in.argc >= 4)
		{
			bool threw = false;
			std::string data = bytes_of(in.cx, in[2], &threw);
			if(threw) return value::exception();
			m->h->download(url, name, &data, in.cx.to_string(in[3]));
		}
		else
		{
			m->h->download(url, name, nullptr, "");
		}

		return value();
	}

	value engine::impl::n_navigate(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 1) return value();
		// a sandboxed frame may navigate only its descendants, and the top with allow-top-navigation
		{
			auto* c = static_cast<impl*>(in.cx.caller_opaque());
			if(c && c != m && c->alive() && c->root_frame == m->root_frame && (c->sandbox & sb_on))
			{
				bool descendant = false;
				for(impl* p = m->parent_frame; p && !descendant; p = p->parent_frame)
					descendant = p == c;

				bool top = m == m->root_frame && (c->sandbox & sb_top);

				if(!descendant && !top)
				{
					c->h->console_message(
						console_error,
						"Unsafe attempt to initiate navigation for frame with URL '" + m->url + "' from frame with URL '" + c->url +
							"'. The frame attempting navigation is sandboxed, and is therefore disallowed from navigating its ancestors.");
					return value();
				}
			}
		}

		std::string url = in.cx.to_string(in[0]);
		// javascript: URLs run in the scripts; a host would run one in whatever document it shows by then
		if(cors::scheme_of(url) == "javascript") return value();

		const bool reload = in.argc > 1 && in.cx.to_bool(in[1]);
		const bool replace = in.argc > 2 && in.cx.to_bool(in[2]);

		std::string by = in.argc > 3 && in[3].is_string() ? in.cx.to_string(in[3]) : std::string();
		if(by.empty())
		{
			auto* c = static_cast<impl*>(in.cx.caller_opaque());
			if(c && c != m && c->alive() && c->root_frame == m->root_frame) by = c->url;
		}

		if(reload)
			m->h->reload(url);
		else if(!by.empty() && by != m->url)
			m->h->navigate_by(url, by, replace);
		else if(replace)
			m->h->navigate_replace(url);
		else
			m->h->navigate(url);

		return value();
	}

	// navigateTop(url): what a frame whose top page is of another origin may do to it (the scripts check for a user
	// gesture). False if it may not.
	value engine::impl::n_navigate_top(const args& in)
	{
		impl* m = self(in.cx);
		impl* top = m->root_frame;
		if(in.argc < 1 || !top || top == m || !top->alive()) return value::boolean(false);
		if((m->sandbox & sb_on) && !(m->sandbox & sb_top)) return value::boolean(false);

		std::string url = in.cx.to_string(in[0]);
		std::string scheme = cors::scheme_of(url);
		if(scheme != "http" && scheme != "https") return value::boolean(false);

		top->h->navigate_by(url, m->url, false);
		return value::boolean(true);
	}

	value engine::impl::n_page_origin(const args& in)
	{
		return in.cx.str(self(in.cx)->page_origin());
	}

	// lh.historyEntry(replace) and lh.historyStep(delta, inPage): see host::history_entry and history_step
	value engine::impl::n_history_entry(const args& in)
	{
		impl* m = self(in.cx);
		m->h->history_entry(m->url, in.argc > 0 && in.cx.to_bool(in[0]));
		return value();
	}

	// lh.historyCounts(): [entries before, entries after] this document's in the tab (host::history_counts)
	value engine::impl::n_history_counts(const args& in)
	{
		int before = 0;
		int after = 0;
		self(in.cx)->h->history_counts(before, after);

		value out = in.cx.array();
		in.cx.set_index(out, 0, in.cx.num(std::max(0, before)));
		in.cx.set_index(out, 1, in.cx.num(std::max(0, after)));
		return out;
	}

	// TextDecoder for what the scripts do not decode themselves: the name of the encoding a label means ("" for
	// none), and bytes in an encoding as text. The decoders are the ones pages are read with.
	value engine::impl::n_encoding_name(const args& in)
	{
		html::encoding coding = in.argc > 0 ? html::get_encoding(in.cx.to_string(in[0])) : html::encoding::null;
		// a label of "replacement" is one a decoder must refuse
		return in.cx.str(coding == html::encoding::replacement ? "" : html::encoding_name(coding));
	}

	value engine::impl::n_decode_text(const args& in)
	{
		if(in.argc < 2) return in.cx.str("");

		html::encoding coding = html::get_encoding(in.cx.to_string(in[1]));
		if(coding == html::encoding::null) return value::null();

		return in.cx.str(html::decode(bytes_of(in.cx, in[0]), coding));
	}

	// [url, kind, startAgo, duration, dns, connect, tls, wait, receive, received, status, fromCache, allowed] each
	value engine::impl::n_resource_timings(const args& in)
	{
		impl* m = self(in.cx);
		std::vector<resource_timing> list;
		m->h->resource_timings(list);

		value out = in.cx.array();
		uint32_t n = 0;
		for(const auto& r : list)
		{
			value item = in.cx.array();
			const double numbers[] = {r.start_ago,         r.duration,       r.dns, r.connect, r.tls, r.wait, r.receive,
			                          (double) r.received, (double) r.status};

			in.cx.set_index(item, 0, in.cx.str(r.url.c_str()));
			in.cx.set_index(item, 1, in.cx.str(r.kind.c_str()));
			for(uint32_t i = 0; i < std::size(numbers); i++)
				in.cx.set_index(item, 2 + i, in.cx.num(numbers[i]));
			in.cx.set_index(item, 11, value::boolean(r.from_cache));
			in.cx.set_index(item, 12, value::boolean(r.timing_allowed));
			in.cx.set_index(item, 13, in.cx.str(r.encoding.c_str()));
			in.cx.set_index(item, 14, in.cx.num((double) r.decoded));
			in.cx.set_index(out, n++, item);
		}

		return out;
	}

	value engine::impl::n_history_step(const args& in)
	{
		impl* m = self(in.cx);
		int32_t delta = 0;
		if(in.argc > 0) in.cx.to_int32(delta, in[0]);

		m->h->history_step(delta, in.argc > 1 && in.cx.to_bool(in[1]));
		return value();
	}

	value engine::impl::n_set_url(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 1) return value();

		std::string url = in.cx.to_string(in[0]);
		std::string origin = cors::origin_of(m->url);

		if(url == m->url || cors::origin_of(url) != origin || cors::scheme_of(url) != cors::scheme_of(m->url)) return value();

		// opaque origins all compare equal, so only query and fragment may change
		if((origin == "null" || origin == "file://") &&
		   url.substr(0, url.find_first_of("?#")) != m->url.substr(0, m->url.find_first_of("?#")))
			return value();

		m->url = url;
		m->h->url_changed(url);
		return value();
	}

	value engine::impl::n_sandbox(const args& in)
	{
		return in.cx.int32(self(in.cx)->sandbox);
	}

	value engine::impl::n_devtools_active(const args& in)
	{
		return in.cx.boolean(self(in.cx)->devtools_calls > 0);
	}

	value engine::impl::n_set_title(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc > 0) m->doc->container()->set_caption(in.cx.to_string(in[0]).c_str());
		return value();
	}

	value engine::impl::n_now(const args& in)
	{
		return in.cx.num(self(in.cx)->now());
	}

	value engine::impl::n_user_agent(const args& in)
	{
		return in.cx.str(self(in.cx)->h->user_agent());
	}

	value engine::impl::n_accept_language(const args& in)
	{
		return in.cx.str(self(in.cx)->h->accept_language());
	}

	value engine::impl::n_pdf_viewer(const args& in)
	{
		return in.cx.boolean(self(in.cx)->h->pdf_viewer());
	}

	value engine::impl::n_time_zone(const args& in)
	{
		return in.cx.str(self(in.cx)->h->time_zone());
	}

	value engine::impl::n_wake_lock(const args& in)
	{
		self(in.cx)->h->wake_lock(in.argc > 0 && in.cx.to_bool(in[0]));
		return value();
	}

	value engine::impl::n_hardware_concurrency(const args& in)
	{
		unsigned n = std::thread::hardware_concurrency();
		return in.cx.int32(n ? static_cast<int32_t>(n) : 4);
	}

	value engine::impl::n_url(const args& in)
	{
		return in.cx.str(self(in.cx)->url);
	}

	// document.referrer of a frame: its parent's URL as the frame's request sent it (strict-origin-when-cross-origin:
	// the whole URL to the same origin, the origin to another, nothing from https to http). Embedded players
	// read it for the site they are on. A top-level page has none here.
	value engine::impl::n_referrer(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->parent_frame || m->detached || !m->parent_frame->alive()) return in.cx.str("");

		std::string from = m->parent_frame->url;
		if(m->parent_frame->parent_frame && from.starts_with("about:")) from = m->parent_frame->parent_frame->url;

		std::string origin = cors::origin_of(from);
		if(!origin.starts_with("http")) return in.cx.str("");
		if(from.starts_with("https:") && m->url.starts_with("http:")) return in.cx.str("");

		if(m->same_origin(m->parent_frame)) return in.cx.str(from.substr(0, from.find('#')));
		return in.cx.str(origin + "/");
	}

	value engine::impl::n_document_bytes(const args& in)
	{
		auto* m = self(in.cx);
		return in.cx.num(m->doc ? static_cast<double>(m->doc->source_size()) : 0.0);
	}
} // namespace yurba::html::js
