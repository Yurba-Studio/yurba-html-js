#include "js_engine_impl.h"

namespace yurba::html::js
{
	// threw: a getter threw; the exception is pending
	std::string engine::impl::bytes_of(const context& ctx, const value& v, bool* threw)
	{
		if(threw) *threw = false;
		if(v.is_string()) return ctx.to_string(v);

		uint8_t* p = nullptr;
		size_t size = 0;

		if(v.is_array_buffer())
		{
			ctx.array_buffer_data(v, p, size);
			return p ? std::string((const char*) p, size) : std::string();
		}

		if(v.is_typed_array())
		{
			value buf;
			size_t offset = 0;
			size_t length = 0;
			if(!ctx.typed_array_view(v, buf, offset, length)) return {};

			ctx.array_buffer_data(buf, p, size);
			std::string ret;
			if(p && offset <= size && length <= size - offset) ret.assign((const char*) p + offset, length);
			return ret;
		}

		if(v.is_object())
		{
			// DataView getters can detach the buffer: read pointer and size after them
			value buf = ctx.get(v, "buffer");
			if(buf.is_exception())
			{
				if(threw) *threw = true;
				return {};
			}

			if(buf.is_array_buffer())
			{
				int64_t offset = 0;
				int64_t length = 0;
				value o = ctx.get(v, "byteOffset");
				value l = o.is_exception() ? value::exception() : ctx.get(v, "byteLength");
				if(o.is_exception() || l.is_exception() || !ctx.to_int64(offset, o) || !ctx.to_int64(length, l))
				{
					if(threw) *threw = true;
					return {};
				}

				ctx.array_buffer_data(buf, p, size);
				std::string ret;
				if(p && offset >= 0 && length >= 0 && (uint64_t) offset <= size && (uint64_t) length <= size - (size_t) offset)
					ret.assign((const char*) p + offset, (size_t) length);
				return ret;
			}
		}

		return ctx.to_string(v);
	}

	value engine::impl::header_array(const context& ctx, const std::vector<std::pair<std::string, std::string>>& headers)
	{
		value arr = ctx.array();
		uint32_t i = 0;

		for(const auto& hdr : headers)
		{
			ctx.set_index(arr, i++, ctx.str(hdr.first));
			ctx.set_index(arr, i++, ctx.str(hdr.second));
		}

		return arr;
	}

	// "file://" for a local page, "null" for an opaque origin
	std::string engine::impl::page_origin() const
	{
		if(sandboxed(sb_same_origin)) return "null";
		if(parent_frame && url.starts_with("about:")) return parent_frame->page_origin();
		return cors::origin_of(url);
	}

	void engine::impl::cors_blocked(const cors_state& st, const std::string& reason)
	{
		h->console_message(console_error, "Access to " + st.initiator + " at '" + st.url + "' from origin '" + st.origin +
		                                      "' has been blocked by CORS policy: " + reason);
	}

	// Fetch-standard checks before the host sees the request; with st.preflight set, pf must go first.
	bool engine::impl::prepare_request(fetch_request& req, cors_state& st, fetch_request& pf, std::string& error)
	{
		st.mode = req.mode;
		if(st.mode.empty()) return true;

		if(csp)
		{
			req.url = csp->upgrade(req.url);
			// scripts are checked through their elements
			if(st.mode != "script" && !csp->allows_url("connect-src", req.url, false, "connect to", &error))
			{
				h->console_message(console_error, error);
				return false;
			}
		}

		std::string origin = page_origin();
		st.origin = origin;
		st.url = req.url;
		st.method = req.method;
		st.redirect = req.redirect;

		std::string scheme = cors::scheme_of(req.url);
		if(scheme == "file")
		{
			if(origin != "file://")
			{
				error = "Not allowed to load local resource: " + req.url;
				h->console_message(console_error, error);
				return false;
			}
		}
		else if(scheme != "http" && scheme != "https" && scheme != "data")
		{
			error = "URL scheme '" + scheme + "' is not supported.";
			h->console_message(console_error, "Fetch API cannot load " + req.url + ". " + error);
			return false;
		}

		if(cors::is_mixed_content(url, req.url))
		{
			error = "Mixed Content: The page at '" + url + "' was loaded over HTTPS, but requested an insecure resource '" + req.url +
			        "'. This request has been blocked; the content must be served over HTTPS.";
			h->console_message(console_error, error);
			return false;
		}

		if(st.mode == "script") return true;

		std::erase_if(req.headers, [](const std::pair<std::string, std::string>& hdr)
		              { return cors::is_forbidden_request_header(cors::lower(hdr.first)); });

		st.cross = scheme != "data" && (origin == "null" || cors::origin_of(req.url) != origin);
		st.credentials = req.credentials == "include";
		bool cookies = st.credentials || (req.credentials == "same-origin" && !st.cross);
		req.credentials = !cookies ? "omit" : st.credentials ? "include" : "same-origin";
		req.origin = origin;
		st.origin = origin == "file://" ? "null" : origin;

		if(!st.cross)
		{
			if(req.method != "GET" && req.method != "HEAD" && scheme != "data") req.headers.emplace_back("Origin", st.origin);
			return true;
		}

		if(st.mode == "same-origin")
		{
			error = "Request mode is \"same-origin\" but the URL's origin is not same as the request origin " + st.origin + ".";
			h->console_message(console_error, "Fetch API cannot load " + req.url + ". " + error);
			return false;
		}

		if(st.mode == "no-cors")
		{
			if(!cors::is_simple_method(req.method))
			{
				error = "'" + req.method + "' is unsupported in no-cors mode.";
				h->console_message(console_error, "Fetch API cannot load " + req.url + ". " + error);
				return false;
			}

			std::erase_if(req.headers, [](const std::pair<std::string, std::string>& hdr)
			              { return !cors::is_safelisted_request_header(cors::lower(hdr.first), hdr.second); });

			st.opaque = true;
			return true;
		}

		std::vector<std::string> exempt = {"origin"};
		if(st.initiator == "EventSource")
		{
			exempt.push_back("cache-control");
			exempt.push_back("last-event-id");
		}

		st.unsafe = cors::unsafe_request_headers(req.headers, exempt);
		req.headers.emplace_back("Origin", st.origin);

		if(cors::is_simple_method(req.method) && st.unsafe.empty()) return true;
		if(cors::preflight_cached(st.origin, req.url, st.credentials, req.method, st.unsafe)) return true;

		st.preflight = true;

		pf = fetch_request();
		pf.url = req.url;
		pf.method = "OPTIONS";
		pf.headers = cors::preflight_headers(st.origin, req.method, st.unsafe);
		pf.credentials = "omit";
		pf.cache = "no-store";
		pf.redirect = "error";
		pf.referrer = req.referrer;
		pf.timeout_ms = req.timeout_ms;
		pf.keepalive = req.keepalive;

		return true;
	}

	bool engine::impl::preflight_passed(cors_state& st, int status, const cors::header_list& headers, const std::string& error)
	{
		std::string reason;
		if(!error.empty())
			reason = "Response to preflight request doesn't pass access control check: " + error;
		else if(cors::check_preflight(status, headers, st.origin, st.url, st.credentials, st.method, st.unsafe, reason))
			return true;

		cors_blocked(st, reason);
		return false;
	}

	// false: scripts can't read the response, which surfaces as a network error
	bool engine::impl::check_head(cors_state& st, fetch_response& head)
	{
		head.type = "basic";
		if(st.mode.empty() || st.mode == "script") return true;

		std::string final_scheme = cors::scheme_of(head.final_url);
		bool cross = st.cross || ((final_scheme == "http" || final_scheme == "https") && cors::origin_of(head.final_url) != page_origin());
		if(!cross) return true;

		if(st.redirect == "manual" && head.status >= 300 && head.status < 400)
		{
			head.headers.clear();
			head.status_text.clear();
			head.content_type.clear();
			head.type = "opaqueredirect";
			st.opaque = true;
			return true;
		}

		if(st.mode == "same-origin")
		{
			h->console_message(console_error,
			                   "Fetch API cannot load " + st.url +
			                       ". Request mode is \"same-origin\" but the URL's origin is not same as the request origin " + st.origin +
			                       ".");
			return false;
		}

		if(st.mode == "no-cors")
		{
			head.status = 0;
			head.status_text.clear();
			head.headers.clear();
			head.content_type.clear();
			head.final_url.clear();
			head.redirected = false;
			head.type = "opaque";
			st.opaque = true;
			return true;
		}

		std::string reason;
		if(!cors::check_response(head.headers, st.origin, st.credentials, reason))
		{
			cors_blocked(st, reason);
			return false;
		}

		head.headers = cors::exposed_headers(head.headers, st.credentials);
		head.type = "cors";
		return true;
	}

	// true if stopped at the deadline: the rest stays at the front of the inbox so the page can paint and take input
	bool engine::impl::process_net(std::chrono::steady_clock::time_point deadline)
	{
		std::deque<net_event> events;
		{
			std::lock_guard<std::mutex> guard(inbox->mutex);
			events.swap(inbox->events);
		}

		if(events.empty()) return false;

		context ctx = cx();
		for(size_t i = 0; i < events.size(); i++)
		{
			if(i && std::chrono::steady_clock::now() >= deadline)
			{
				std::lock_guard<std::mutex> guard(inbox->mutex);
				inbox->events.insert(inbox->events.begin(), std::make_move_iterator(events.begin() + i),
				                     std::make_move_iterator(events.end()));
				return true;
			}

			net_event& e = events[i];

			if(e.kind == net_event::k_media)
			{
				media_event(e);
				continue;
			}
			if(e.kind == net_event::k_media_fetch || e.kind == net_event::k_media_head)
			{
				media_loader_event(e);
				continue;
			}
			if(e.kind == net_event::k_audio)
			{
				audio_event(e);
				continue;
			}
			if(e.kind == net_event::k_capture)
			{
				capture_event(e);
				continue;
			}
			if(e.kind == net_event::k_recorder)
			{
				recorder_event(e);
				continue;
			}
			if(e.kind == net_event::k_vcodec)
			{
				codec_event(e);
				continue;
			}
			if(e.kind == net_event::k_canvas_commit)
			{
				canvas_commit_event(e);
				continue;
			}
			if(e.kind == net_event::k_rtc)
			{
				rtc_event(e);
				continue;
			}

			if(e.kind == net_event::k_speech)
			{
				context c = cx();
				value args[4] = {c.int32(e.op), c.str(e.data), c.int32(e.code), c.num(e.number)};
				hook("speech", 4, args);
				continue;
			}

			if(e.kind == net_event::k_broadcast)
			{
				context c = cx();
				value args[2] = {c.int32(e.op), c.array_buffer(e.data)};
				hook("broadcast", 2, args);
				continue;
			}

			if(e.kind == net_event::k_lock)
			{
				waiting_locks.erase(e.lock);
				// given back meanwhile
				if(!locks.contains(e.lock)) continue;
				if(e.code != (int) lock_store::outcome::granted) locks.erase(e.lock);

				context c = cx();
				value args[3] = {c.num((double) e.lock), c.int32(e.code), c.num((double) e.generation)};
				hook("lock", 3, args);
				continue;
			}

			if(e.kind == net_event::k_window)
			{
				context c = cx();
				value data = e.op == window_navigate ? c.str(e.data) : c.array_buffer(e.data);
				value args[4] = {c.int32(e.op), c.num(e.number), data, c.str(e.text)};
				hook("window", 4, args);
				continue;
			}

			auto it = net_ops.find(e.op);
			if(it == net_ops.end()) continue; // cancelled

			cors_state* st = it->second.cors.get();

			if(st && st->preflight)
			{
				if(e.kind == net_event::k_head)
				{
					st->preflight_head = true;
					st->preflight_status = e.response.status;
					st->preflight_headers = std::move(e.response.headers);
					continue;
				}

				if(e.kind == net_event::k_data) continue;

				if(preflight_passed(*st, st->preflight_status, st->preflight_headers,
				                    !e.data.empty()      ? e.data
				                    : st->preflight_head ? ""
				                                         : "no response"))
				{
					st->preflight = false;
					uint64_t id = 0;
					if(h->fetch_start(id, st->main, std::make_shared<fetch_bridge>(inbox, e.op)))
					{
						it->second.host_id = id;
						continue;
					}
					e.data = "the request could not be started";
				}
				else
				{
					e.data = "CORS preflight failed";
				}
			}

			if(st && e.kind == net_event::k_head && !check_head(*st, e.response))
			{
				h->fetch_cancel(it->second.host_id);
				e.kind = net_event::k_end;
				e.data = "blocked by the same-origin policy";
			}

			if(st && st->opaque && e.kind == net_event::k_data) continue;

			std::vector<value> args;
			args.push_back(ctx.int32(e.op));

			switch(e.kind)
			{
			case net_event::k_head:
				args.push_back(ctx.str("head"));
				args.push_back(ctx.int32(e.response.status));
				args.push_back(ctx.str(e.response.status_text));
				args.push_back(ctx.str(e.response.final_url));
				args.push_back(header_array(ctx, e.response.headers));
				args.push_back(ctx.boolean(e.response.redirected));
				args.push_back(ctx.str(e.response.type));
				break;
			case net_event::k_data:
				args.push_back(ctx.str("data"));
				args.push_back(ctx.array_buffer(e.data));
				break;
			case net_event::k_end:
				args.push_back(ctx.str("end"));
				args.push_back(ctx.str(e.data));
				net_ops.erase(it);
				pending_fetches--;
				break;
			case net_event::k_ws_open:
				args.push_back(ctx.str("open"));
				args.push_back(ctx.str(e.data));
				args.push_back(ctx.str(e.text));
				break;
			case net_event::k_ws_message:
				args.push_back(ctx.str("message"));
				args.push_back(e.flag ? ctx.array_buffer(e.data) : ctx.str(e.data));
				break;
			case net_event::k_ws_close:
				args.push_back(ctx.str("close"));
				args.push_back(ctx.int32(e.code));
				args.push_back(ctx.str(e.text));
				args.push_back(ctx.boolean(e.flag));
				args.push_back(ctx.str(e.data));
				net_ops.erase(it);
				open_sockets--;
				break;
			case net_event::k_worker_message:
				args.push_back(ctx.str("wmessage"));
				args.push_back(ctx.array_buffer(e.data));
				break;
			case net_event::k_worker_error:
				args.push_back(ctx.str("werror"));
				args.push_back(ctx.str(e.data));
				args.push_back(ctx.str(e.text));
				args.push_back(ctx.int32(e.code));
				break;
			}

			hook("net", (int) args.size(), args.data());
		}

		return false;
	}

	// (url, method, body, [name, value, ...], options)
	fetch_request engine::impl::read_request(const args& in, bool& threw)
	{
		threw = false;
		const context& ctx = in.cx;
		const int argc = in.argc;

		auto argv = [&](int i)
		{
			return in[i];
		};

		fetch_request req;
		req.mode = "cors";
		req.url = argc > 0 ? ctx.to_string(argv(0)) : "";
		if(argc > 1 && argv(1).is_string()) req.method = ctx.to_string(argv(1));

		if(argc > 2 && !argv(2).is_undefined() && !argv(2).is_null())
		{
			req.body = bytes_of(ctx, argv(2), &threw);
			if(threw) return req;
		}

		if(argc > 3 && argv(3).is_array())
		{
			int64_t len = ctx.length(argv(3));
			for(int64_t i = 0; i + 1 < len; i += 2)
			{
				value k = ctx.get_index(argv(3), (uint32_t) i);
				value v = ctx.get_index(argv(3), (uint32_t) i + 1);

				std::string name = ctx.to_string(k);
				std::string text = ctx.to_string(v);

				// CR/LF/NUL would let the script inject headers
				static const char bad_name[] = {'\0', '\r', '\n', ':', '\t', ' '};
				if(name.empty() || name.find_first_of(bad_name, 0, sizeof(bad_name)) != std::string::npos ||
				   text.find_first_of(bad_name, 0, 3) != std::string::npos) // NUL, CR, LF
					continue;

				req.headers.emplace_back(std::move(name), std::move(text));
			}
		}

		if(argc > 4 && argv(4).is_object())
		{
			auto str = [&](const char* name, std::string& out)
			{
				value v = ctx.get(argv(4), name);
				if(v.is_string()) out = ctx.to_string(v);
			};

			str("cache", req.cache);
			str("redirect", req.redirect);
			str("credentials", req.credentials);
			str("referrer", req.referrer);
			str("mode", req.mode);
			str("initiator", req.initiator);
			if(req.mode != "no-cors" && req.mode != "same-origin" && req.mode != "script") req.mode = "cors";

			value t = ctx.get(argv(4), "timeout");
			int32_t timeout = 0;
			if(t.is_number()) ctx.to_int32(timeout, t);
			req.timeout_ms = std::max(0, timeout);

			value k = ctx.get(argv(4), "keepalive");
			req.keepalive = ctx.to_bool(k);
		}

		return req;
	}

	// csp('script', url, nonce, text, parserInserted), csp('attr' | 'url', code), csp('eval', log),
	// csp('worker', url), csp('wasm'); true = allowed
	value engine::impl::n_csp(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 1) return value::boolean(true);

		if(m->sandboxed(sb_scripts))
		{
			std::string kind = in.cx.to_string(in[0]);
			if(kind == "script" || kind == "attr" || kind == "url" || kind == "eval" || kind == "worker" || kind == "wasm")
			{
				if(kind != "eval" || in.argc < 2 || in.cx.to_bool(in[1]))
					m->h->console_message(console_error,
					                      "Blocked script execution in '" + m->url +
					                          "' because the document's frame is sandboxed and the 'allow-scripts' permission is not set.");
				return value::boolean(false);
			}
		}

		if(!m->csp) return value::boolean(true);

		auto arg = [&](int i)
		{
			return in.argc > i && !in[i].is_undefined() && !in[i].is_null() ? in.cx.to_string(in[i]) : std::string();
		};

		std::string kind = arg(0);
		std::string message;
		bool ok = true;

		if(kind == "script")
			ok = m->csp->allows_script(arg(1), arg(2), arg(3), in.argc > 4 && in.cx.to_bool(in[4]), &message);
		else if(kind == "attr")
			ok = m->csp->allows_inline("script-src-attr", "", arg(1), "execute inline event handler", &message);
		else if(kind == "url")
			ok = m->csp->allows_inline("script-src-elem", "", arg(1), "run the JavaScript URL", &message);
		else if(kind == "eval")
			ok = m->csp->allows_eval(in.argc > 1 && !in.cx.to_bool(in[1]) ? nullptr : &message);
		else if(kind == "worker")
			ok = m->csp->allows_url("worker-src", arg(1), false, "create a worker from", &message);
		else if(kind == "wasm")
			ok = m->csp->allows_wasm(&message);

		if(!ok && !message.empty()) m->h->console_message(console_error, message);
		return in.cx.boolean(ok);
	}

	std::string engine::impl::read_initiator(const args& in)
	{
		std::string ret = "fetch";

		if(in.argc > 4 && in[4].is_object())
		{
			value v = in.cx.get(in[4], "initiator");
			if(v.is_string()) ret = in.cx.to_string(v);
		}

		return ret;
	}

	value engine::impl::n_fetch(const args& in)
	{
		struct timed
		{
				std::chrono::steady_clock::time_point start = std::chrono::steady_clock::now();

				~timed()
				{
					code_cache::t_timing.fetch_ms +=
						std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
					code_cache::t_timing.fetches++;
				}
		} timing;

		impl* m = self(in.cx);
		bool threw = false;
		fetch_request req = read_request(in, threw);
		if(threw) return value::exception();

		cors_state st;
		fetch_request pf;
		std::string error;
		fetch_response resp;

		st.initiator = read_initiator(in);

		if(!m->prepare_request(req, st, pf, error))
		{
			resp.error = error;
		}
		else if(st.preflight)
		{
			fetch_response r = m->fetch_blocking(pf);
			if(!m->preflight_passed(st, r.status, r.headers, r.error.empty() ? "" : r.error)) resp.error = "CORS preflight failed";
		}

		if(resp.error.empty())
		{
			resp = m->fetch_blocking(req);
			if(resp.error.empty() && !m->check_head(st, resp))
			{
				resp = fetch_response();
				resp.error = "blocked by the same-origin policy";
			}
			if(st.opaque) resp.body.clear();
		}

		bool opaque = resp.type == "opaque";
		value obj = in.cx.object();
		in.cx.set(obj, "status", in.cx.int32(resp.status));
		in.cx.set(obj, "statusText", in.cx.str(resp.status_text));
		in.cx.set(obj, "body", in.cx.array_buffer(resp.body));
		in.cx.set(obj, "contentType", in.cx.str(resp.content_type));
		in.cx.set(obj, "url", in.cx.str(opaque ? "" : resp.final_url.empty() ? req.url : resp.final_url));
		in.cx.set(obj, "error", in.cx.str(resp.error));
		in.cx.set(obj, "redirected", in.cx.boolean(resp.redirected));
		in.cx.set(obj, "type", in.cx.str(resp.type));
		in.cx.set(obj, "headers", header_array(in.cx, resp.headers));
		return obj;
	}

	// 0 if the host has no async downloads
	value engine::impl::n_fetch_start(const args& in)
	{
		impl* m = self(in.cx);
		bool threw = false;
		fetch_request req = read_request(in, threw);
		if(threw) return value::exception();

		auto st = std::make_shared<cors_state>();
		fetch_request pf;
		std::string error;

		st->initiator = read_initiator(in);

		int op = m->next_net_op++;

		if(!m->prepare_request(req, *st, pf, error))
		{
			// refused: fails in a later task, like a network error
			m->net_ops[op] = {0, false, false, nullptr, st};
			m->pending_fetches++;

			net_event e;
			e.op = op;
			e.kind = net_event::k_end;
			e.data = error;
			m->inbox->push(std::move(e));
			return in.cx.int32(op);
		}

		uint64_t id = 0;
		if(st->preflight) st->main = req;
		if(!m->h->fetch_start(id, st->preflight ? pf : req, std::make_shared<fetch_bridge>(m->inbox, op))) return in.cx.int32(0);

		m->net_ops[op] = {id, false, req.keepalive, nullptr, st};
		m->pending_fetches++;
		return in.cx.int32(op);
	}

	value engine::impl::n_fetch_cancel(const args& in)
	{
		impl* m = self(in.cx);
		int32_t op = 0;
		if(in.argc > 0) in.cx.to_int32(op, in[0]);

		auto it = m->net_ops.find(op);
		if(it != m->net_ops.end() && !it->second.websocket)
		{
			m->h->fetch_cancel(it->second.host_id);
			m->net_ops.erase(it);
			m->pending_fetches--;
		}

		return value();
	}

	value engine::impl::n_ws_open(const args& in)
	{
		impl* m = self(in.cx);
		std::string url = in.argc > 0 ? in.cx.to_string(in[0]) : "";

		std::vector<std::string> protocols;
		if(in.argc > 1 && in[1].is_array())
		{
			int64_t len = in.cx.length(in[1]);
			for(int64_t i = 0; i < len; i++)
			{
				value v = in.cx.get_index(in[1], (uint32_t) i);
				protocols.push_back(in.cx.to_string(v));
			}
		}

		std::string error;
		if(m->csp)
		{
			url = m->csp->upgrade(url);
			if(!m->csp->allows_url("connect-src", url, false, "connect to", &error))
			{
				m->h->console_message(console_error, error);
				return in.cx.int32(0);
			}
		}

		if(cors::is_mixed_content(m->url, url))
		{
			m->h->console_message(console_error,
			                      "Mixed Content: The page at '" + m->url +
			                          "' was loaded over HTTPS, but attempted to connect to the insecure WebSocket endpoint '" + url +
			                          "'. This request has been blocked; this endpoint must be available over WSS.");
			return in.cx.int32(0);
		}

		int op = m->next_net_op++;
		uint64_t id = 0;
		if(!m->h->websocket_open(id, url, protocols, std::make_shared<websocket_bridge>(m->inbox, op)))
		{
			return in.cx.int32(0);
		}

		m->net_ops[op] = {id, true, false};
		m->open_sockets++;
		return in.cx.int32(op);
	}

	value engine::impl::n_ws_send(const args& in)
	{
		impl* m = self(in.cx);
		int32_t op = 0;

		if(in.argc < 2) return value();

		in.cx.to_int32(op, in[0]);

		auto it = m->net_ops.find(op);
		if(it == m->net_ops.end() || !it->second.websocket) return value();

		bool threw = false;
		std::string data = bytes_of(in.cx, in[1], &threw);
		if(threw) return value::exception();

		it = m->net_ops.find(op);
		if(it == m->net_ops.end() || !it->second.websocket) return value();

		m->h->websocket_send(it->second.host_id, data, !in[1].is_string());
		return value();
	}

	value engine::impl::n_ws_close(const args& in)
	{
		impl* m = self(in.cx);
		int32_t op = 0;
		int32_t code = 0;
		if(in.argc > 0) in.cx.to_int32(op, in[0]);
		if(in.argc > 1) in.cx.to_int32(code, in[1]);

		auto it = m->net_ops.find(op);
		if(it == m->net_ops.end() || !it->second.websocket) return value();

		m->h->websocket_close(it->second.host_id, code, in.argc > 2 ? in.cx.to_string(in[2]) : "");
		return value();
	}

	void engine::impl::terminate_worker(worker_link& link)
	{
		link.terminated = true;
		link.notify();
	}

	bool engine::impl::workers_busy() const
	{
		for(const auto& op : net_ops)
		{
			if(op.second.worker && op.second.worker->busy) return true;
		}

		std::erase_if(ending_workers, [](const std::shared_ptr<worker_link>& link) { return !link->busy; });
		return !ending_workers.empty();
	}

	// workerStart(url, source or null to download url, name, module)
	value engine::impl::n_worker_start(const args& in)
	{
		impl* m = self(in.cx);
		std::string url = in.argc > 0 ? in.cx.to_string(in[0]) : "";
		bool has_source = in.argc > 1 && in[1].is_string();
		std::string source = has_source ? in.cx.to_string(in[1]) : "";
		std::string name = in.argc > 2 ? in.cx.to_string(in[2]) : "";
		bool module = in.argc > 3 && in.cx.to_bool(in[3]);

		std::shared_ptr<host> net = m->h->worker_host(url);
		if(!net) return in.cx.int32(0);

		auto link = std::make_shared<worker_link>();
		int op = m->next_net_op++;
		link->page = m->inbox;
		link->op = op;

		net_op entry;
		entry.worker = link;
		m->net_ops[op] = entry;

		// default stack size: V8 derives its stack limit from it
		try
		{
			std::thread(run_worker, link, net, url, source, has_source, name, module, std::shared_ptr<webaudio::worklet_pipe>()).detach();
		}
		catch(...)
		{
			m->net_ops.erase(op);
			return in.cx.int32(0);
		}

		return in.cx.int32(op);
	}

	value engine::impl::n_worker_post(const args& in)
	{
		impl* m = self(in.cx);
		int32_t op = 0;
		if(in.argc < 2) return value();
		in.cx.to_int32(op, in[0]);

		// before the lookup and outside the lock: getters run JS
		std::string bytes = bytes_of(in.cx, in[1]);

		auto it = m->net_ops.find(op);
		if(it == m->net_ops.end() || !it->second.worker) return value();

		worker_link& link = *it->second.worker;
		{
			std::lock_guard<std::mutex> guard(link.mutex);
			link.messages.push_back(std::move(bytes));
			link.busy = true;
		}
		link.cv.notify_all();
		return value();
	}

	value engine::impl::n_worker_terminate(const args& in)
	{
		impl* m = self(in.cx);
		int32_t op = 0;
		if(in.argc > 0) in.cx.to_int32(op, in[0]);

		auto it = m->net_ops.find(op);
		if(it == m->net_ops.end() || !it->second.worker) return value();

		it->second.worker->busy = true; // until it gave back what it held
		terminate_worker(*it->second.worker);
		m->ending_workers.push_back(it->second.worker);
		m->net_ops.erase(it);
		return value();
	}

	value engine::impl::n_worker_post_parent(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->worker_self || in.argc < 1) return value();

		net_event e;
		e.kind = net_event::k_worker_message;
		e.data = bytes_of(in.cx, in[0]);

		m->worker_self->post_to_page(std::move(e));
		return value();
	}

	value engine::impl::n_worker_error(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->worker_self) return value();

		net_event e;
		e.kind = net_event::k_worker_error;
		e.data = in.argc > 0 ? in.cx.to_string(in[0]) : "";
		e.text = in.argc > 1 ? in.cx.to_string(in[1]) : m->url;
		if(in.argc > 2) in.cx.to_int32(e.code, in[2]);

		m->worker_self->post_to_page(std::move(e));
		return value();
	}

	// the worker ends after the current task
	value engine::impl::n_worker_close(const args& in)
	{
		self(in.cx)->worker_closing = true;
		return value();
	}

	value engine::impl::n_serialize(const args& in)
	{
		std::string bytes;
		if(!in.cx.serialize(in.argc > 0 ? in[0] : value(), bytes)) return value::exception();

		return in.cx.array_buffer(bytes);
	}

	value engine::impl::n_deserialize(const args& in)
	{
		std::string bytes = in.argc > 0 ? bytes_of(in.cx, in[0]) : std::string();
		if(bytes.empty()) return value();

		return in.cx.deserialize(bytes);
	}
} // namespace yurba::html::js
