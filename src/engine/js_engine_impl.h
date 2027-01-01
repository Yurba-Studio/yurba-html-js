#pragma once
#include <fstream>
#include <filesystem>
#include <yurba/html/js/engine.h>
#include <intrin.h>
#include <yurba/html/js/cors.h>
#include <yurba/html/js/csp.h>
#include <yurba/html/js/code_cache.h>
#include <yurba/html/js/web_storage.h>
#include <yurba/html/js/idb_store.h>
#include <yurba/html/js/lock_store.h>
#include "time_zone.h"
#include <yurba/html/js/jsb.h>
#include "web_audio.h"
#include <yurba/html/js/eme.h>
#include <yurba/html/js/media.h>
#include <yurba/html/js/webgl.h>
#include "intl_icu.h"
#include "device_input.h"
#include "platform_version.h"
#include <yurba/html/unicode.h>
#include <yurba/html/attr_key.h>
#include <yurba/html/html_tag.h>
#include <yurba/html/el_control.h>
#include <yurba/html/el_text.h>
#include <yurba/html/encodings.h>
#include <yurba/html/el_script.h>
#include <yurba/html/el_cdata.h>
#include <yurba/html/el_image.h>
#include <yurba/html/el_link.h>
#include <yurba/html/el_style.h>
#include <yurba/html/el_svg.h>
#include <yurba/html/el_canvas.h>
#include <yurba/html/el_media.h>
#include <yurba/html/el_comment.h>
#include <yurba/html/element_animations.h>
#include <yurba/html/render_item.h>
#include <yurba/html/render_table.h>
#include <yurba/html/render_grid.h>
#include <yurba/html/document_container.h>
#include <yurba/html/media_query.h>
#include <yurba/html/rtc.h>
#include <yurba/html/stylesheet.h>
#include <yurba/html/css_values.h>
#include <yurba/html/css_transform.h>
#include <yurba/html/css_tokenizer.h>
#include <yurba/html/css_parser.h>
#include <yurba/html/css_selector.h>
#include <algorithm>
#include <functional>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <map>
#include <mutex>
#include <new>
#include <random>
#include <set>
#include <stdexcept>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <zlib.h>

namespace yurba::html
{
	// html_tag.cpp: [0] bumped at every style attribute set or removal, [1] at every attribute's, in any document (no
	// header: only read here)
	extern std::atomic<uint32_t> attr_generations[2];
} // namespace yurba::html

using namespace yurba::html;

namespace yurba::html::js
{
	inline std::mutex s_unknown_lock;
	inline std::map<const void*, uint64_t> s_unknown_sites;

	inline void note_unknown_damage(const void* site)
	{
		std::lock_guard<std::mutex> guard(s_unknown_lock);
		s_unknown_sites[site]++;
	}

	using jsb::args;
	using jsb::context;
	using jsb::global;
	using jsb::try_catch;
	using jsb::value;

	void register_crypto_natives(const context& ctx, value lh);
	void crypto_native_refs(std::vector<intptr_t>& out);

	namespace detail
	{
		// A script's number as an integer type. A plain cast of NaN, an infinity or a number out of the type's range
		// is undefined behaviour; here NaN gives 0 and the rest is clamped to the range.
		template<class T>
		T int_of(double v)
		{
			if(!(v == v)) return 0;
			if(v <= static_cast<double>(std::numeric_limits<T>::min())) return std::numeric_limits<T>::min();
			if(v >= static_cast<double>(std::numeric_limits<T>::max())) return std::numeric_limits<T>::max();
			return static_cast<T>(v);
		}

		// YURBA_HTML_JSPROF=1: script profile to stderr at exit
		struct js_profiler
		{
				bool enabled = getenv("YURBA_HTML_JSPROF") != nullptr;
				std::mutex lock; // workers run their runtimes on their own threads
				std::unordered_map<std::string, unsigned> self;
				std::unordered_map<std::string, unsigned> total;
				std::unordered_map<std::string, unsigned> files;
				unsigned samples = 0;

				void sample(const context& ctx)
				{
					char buf[4096];
					int n = jsb::sample_stack(ctx, buf, sizeof(buf), 48);
					if(n <= 0) return;

					std::vector<std::string> frames;
					for(const char* p = buf; *p;)
					{
						const char* e = strchr(p, '\n');
						frames.emplace_back(p, e ? e - p : strlen(p));
						if(!e) break;
						p = e + 1;
					}

					std::lock_guard<std::mutex> g(lock);
					samples++;
					const std::string& top = frames[0];
					self[top == "[native]" && frames.size() > 1 ? "[native] < " + frames[1] : top]++;

					std::set<std::string> seen;
					for(const auto& f : frames)
						if(seen.insert(f).second) total[f]++;

					for(const auto& f : frames)
					{
						if(f == "[native]") continue;
						size_t sp = f.find(' ');
						size_t colon = f.rfind(':');
						files[sp != std::string::npos && colon > sp ? f.substr(sp + 1, colon - sp - 1) : f]++;
						break;
					}
				}

				static void print(const char* title, const std::unordered_map<std::string, unsigned>& m, unsigned samples, size_t top)
				{
					std::vector<std::pair<unsigned, std::string>> v;
					for(const auto& kv : m)
						v.emplace_back(kv.second, kv.first);

					std::sort(v.begin(), v.end(), [](const auto& a, const auto& b) { return a.first > b.first; });

					fprintf(stderr, "%s (%u samples):\n", title, samples);
					for(size_t i = 0; i < v.size() && i < top; i++)
						fprintf(stderr, "  %6.1f%%  %s\n", 100.0 * v[i].first / samples, v[i].second.c_str());
				}

				~js_profiler()
				{
					if(!enabled || !samples) return;
					print("script files (self)", files, samples, 15);
					print("script functions (self)", self, samples, 40);
					print("script functions (total)", total, samples, 40);
				}
		};

		inline js_profiler g_js_profiler;

		// YURBA_HTML_QUERYLOG=1: selector times to stderr at exit
		struct query_log
		{
				bool enabled = getenv("YURBA_HTML_QUERYLOG") != nullptr;
				std::mutex lock;

				struct entry
				{
						double ms = 0;
						unsigned calls = 0;
						unsigned kept = 0; // answered from class_lists
				};

				std::unordered_map<std::string, entry> by_selector;

				void add(const std::string& sel, double ms, bool kept)
				{
					std::lock_guard<std::mutex> g(lock);
					auto& e = by_selector[sel];
					e.ms += ms;
					e.calls++;
					if(kept) e.kept++;
				}

				~query_log()
				{
					if(!enabled || by_selector.empty()) return;

					std::vector<std::pair<double, std::string>> v;
					double total = 0;
					unsigned calls = 0;

					for(const auto& kv : by_selector)
					{
						v.emplace_back(kv.second.ms, kv.first);
						total += kv.second.ms;
						calls += kv.second.calls;
					}

					std::sort(v.begin(), v.end(), [](const auto& a, const auto& b) { return a.first > b.first; });
					fprintf(stderr, "queries: %.1f ms, %u calls, %zu selectors\n", total, calls, v.size());

					for(size_t i = 0; i < v.size() && i < (getenv("YURBA_HTML_QUERYLOG_ALL") ? v.size() : 30); i++)
					{
						const entry& e = by_selector[v[i].second];
						fprintf(stderr, "  %8.2f ms %7u (%u kept)  %.150s\n", v[i].first, e.calls, e.kept, v[i].second.c_str());
					}
				}
		};

		inline query_log g_query_log;

		struct list_data;

		// 01-core.js LIST_*
		enum class list_kind
		{
			child_nodes,
			children,
			tag,
			class_name,
			document_tag, // of the document, its root included
			document_class,
			script, // dom.js's own query
			script_named
		};

		struct node_data : jsb::wrapper_base
		{
				element::ptr el;
				list_data* lists = nullptr; // its live lists (js_engine_lists.cpp)

				static constexpr uint8_t k_foreign = 4;  // the root of a document made by script, which only dom.js knows
				static constexpr uint8_t k_slotting = 8; // light children of it were put into slots

				// The event types it, or its shadow root, has listeners for. The bits are HEARS in 01-core.js.
				struct hears_type
				{
						string_id type;
						uint8_t bits;
						bool of_root;
				};

				using hears_list = std::vector<hears_type>;
				std::unique_ptr<hears_list> hears;

				static uint8_t hears_bits(const hears_list& list, string_id type, bool of_root)
				{
					for(const hears_type& h : list)
						if(h.type == type && h.of_root == of_root) return h.bits;
					return 0;
				}

				uint8_t hears_bits(string_id type, bool of_root) const { return hears ? hears_bits(*hears, type, of_root) : 0; }

				explicit node_data(element::ptr e) : el(std::move(e)) {}
		};

		// Short attribute texts (ids, class names, attribute values) as V8 strings, kept by their text: Chrome's
		// getters return the element's own string, and making a new one was most of an id read here.
		struct string_cache
		{
				struct entry
				{
						uint32_t hash = 0;
						std::string text;
						v8::Global<v8::String> str;
				};

				static constexpr size_t k_max = 64;
				std::array<entry, 256> slots;

				void put(v8::Isolate* iso, const char* v, v8::ReturnValue<v8::Value> rv)
				{
					uint32_t h = 2166136261u;
					size_t n = 0;
					for(; v[n] && n <= k_max; n++)
						h = (h ^ (uint8_t) v[n]) * 16777619u;
					if(n > k_max) n += strlen(v + n);

					if(n <= k_max)
					{
						entry& e = slots[(h ^ (h >> 8)) & 255];
						if(e.hash == h && e.text.size() == n && memcmp(e.text.data(), v, n) == 0 && !e.str.IsEmpty()) return rv.Set(e.str);

						v8::Local<v8::String> s;
						if(!v8::String::NewFromUtf8(iso, v, v8::NewStringType::kNormal, (int) n).ToLocal(&s)) return;

						e.hash = h;
						e.text.assign(v, n);
						e.str.Reset(iso, s);
						return rv.Set(s);
					}

					v8::Local<v8::String> s;
					if(v8::String::NewFromUtf8(iso, v, v8::NewStringType::kNormal, (int) n).ToLocal(&s)) rv.Set(s);
				}

				// the same as a handle, for a native that returns a value
				v8::Local<v8::String> get(v8::Isolate* iso, const char* v)
				{
					uint32_t h = 2166136261u;
					size_t n = 0;
					for(; v[n] && n <= k_max; n++)
						h = (h ^ (uint8_t) v[n]) * 16777619u;
					if(n > k_max) n += strlen(v + n);

					v8::Local<v8::String> s;
					entry* e = n <= k_max ? &slots[(h ^ (h >> 8)) & 255] : nullptr;
					if(e && e->hash == h && e->text.size() == n && memcmp(e->text.data(), v, n) == 0 && !e->str.IsEmpty())
						return e->str.Get(iso);

					if(!v8::String::NewFromUtf8(iso, v, v8::NewStringType::kNormal, (int) n).ToLocal(&s)) return s;

					if(e)
					{
						e->hash = h;
						e->text.assign(v, n);
						e->str.Reset(iso, s);
					}

					return s;
				}

				void clear()
				{
					for(auto& e : slots)
					{
						e.str.Reset();
						e.text.clear();
						e.hash = 0;
					}
				}
		};

		struct timer_entry
		{
				int id;
				double due;
				double interval;
				bool repeat;
				int nesting = 0; // HTML timer nesting level; 0 = a task, not a timer
				global fn;
				std::vector<global> args;
		};

		constexpr double task_limit_ms = 10000;
		// contexts a page deserializes for its first iframes when it starts (jsb::runtime::prewarm_context); YURBA_HTML_JS_SPARES=<n>
		// sets the count (0: none). They aren't made again: a refill when the page goes idle landed in Google's sign-in
		// check (BotGuard times its token, made right after the user's input stops) and doubled it; YURBA_HTML_JS_SPARES_REFILL
		// turns it on for experiments
		inline const size_t k_spare_contexts = []
		{
			const char* v = getenv("YURBA_HTML_JS_SPARES");
			return v ? (size_t) atoi(v) : (size_t) 2;
		}();
		inline const bool k_spare_refill = getenv("YURBA_HTML_JS_SPARES_REFILL") != nullptr;

		struct net_event
		{
				enum kind_t
				{
					k_head,
					k_data,
					k_end,
					k_ws_open,
					k_ws_message,
					k_ws_close,
					k_worker_message, // a worker posted a message to its page
					k_worker_error,   // uncaught error in a worker
					k_media,          // player event (op: its id; code, sb, number)
					k_media_fetch,    // media resource wants bytes from another offset (op: its loader)
					k_media_head,     // media resource response arrived (op: its loader)
					k_audio,          // Web Audio (op: context or decode job; code: the event)
					k_capture,        // getUserMedia device opened (op: the request; capture, or data: the error)
					k_recorder,       // MediaRecorder (op: its id; code 1 = data in data, code 2 = end with data as the error)
					k_broadcast,      // BroadcastChannel message (op: the local channel; data: serialized)
					k_speech,         // speechSynthesis (op: utterance; data: event type; code, number: the word)
					k_vcodec,         // VideoEncoder/VideoDecoder (op: codec id; code: vcodec_*)
					k_canvas_commit,  // a worker's OffscreenCanvas drew (number: the link; data: BGRA; code, sb: size; flag: tainted)
					k_rtc,            // WebRTC (op: the peer; text: event type; code: the operation; sb: the data channel; data:
									  // JSON, or the message for dcmessage, the payload for frame; flag: binary message;
									  // number; json: a frame's properties)
					k_window,         // window.open link (op: window_*; number: the window's token; data: serialized or a URL;
									  // text: the sender's origin)
					k_lock            // lock_store's answer (lock: the ticket; code: lock_store::outcome; generation)
				};

				int op = 0;
				kind_t kind = k_end;
				fetch_response response;                       // head
				std::string data;                              // data, ws_message, worker_message (serialized); error for end, ws_close and
															   // worker_error; protocol for ws_open
				std::string text;                              // ws_close reason, ws_open extensions, worker_error file
				int code = 0;                                  // ws_close code, worker_error line
				bool flag = false;                             // binary (ws_message), clean (ws_close)
				int sb = -1;                                   // media: source buffer
				double number = 0;                             // media: event value
				uint64_t lock = 0;                             // k_lock
				uint64_t generation = 0;                       // k_lock
				std::shared_ptr<html::capture_source> capture; // k_capture
				std::string json;                              // k_rtc "frame": the frame's properties (data holds its payload)
				std::shared_ptr<void> canvas;                  // k_canvas_commit without data: document_container::canvas_share's copy
		};

		struct net_inbox;

		// BroadcastChannels of all pages and workers in the process; tabs are threads.
		struct broadcast_entry
		{
				std::string key; // origin + "\n" + name
				std::weak_ptr<net_inbox> inbox;
				int id = 0;
		};

		inline std::mutex g_broadcast_lock;
		inline std::vector<broadcast_entry> g_broadcast;
		inline int g_broadcast_next = 1;
		inline std::function<void(const std::string&, const std::string&)> g_broadcast_relay; // under g_broadcast_lock

		// Host threads push, the engine thread drains; event objects keep it past the engine (alive = false).
		struct net_inbox
		{
				std::mutex mutex;
				std::condition_variable cv;
				std::deque<net_event> events;
				host* h = nullptr;
				bool alive = true;

				void push(net_event&& e)
				{
					std::lock_guard<std::mutex> guard(mutex);
					if(!alive) return;

					bool was_empty = events.empty();

					if(e.kind == net_event::k_data && !events.empty() && events.back().kind == net_event::k_data &&
					   events.back().op == e.op)
					{
						events.back().data += e.data;
					}
					else
					{
						events.push_back(std::move(e));
					}

					cv.notify_all();
					if(was_empty) h->wake();
				}
		};

		// Windows opened by window.open(), by token. The opener's WindowProxy and the new window's window.opener reach
		// each other through it: the window is a tab (a thread of its own), which navigates, so its current top-level
		// document's inbox is put here as each starts. The opener is the document that called open(), a frame too
		// (Google's sign-in button opens its chooser from its iframe and gets the answer back through opener).
		struct window_entry
		{
				uint64_t tab = 0; // the window's host::tab_id, once a document of it started
				std::weak_ptr<net_inbox> inbox;
				std::string origin;
				std::weak_ptr<net_inbox> opener;
				std::string opener_origin;
				uint64_t opener_tab = 0;
				std::string name;
		};

		enum
		{
			window_to_opened = 1, // a message from the opener
			window_to_opener,     // a message from the window it opened
			window_close,
			window_navigate
		};

		inline std::mutex g_windows_lock;
		inline std::map<uint64_t, window_entry> g_windows; // a closed window's entry is gone
		inline uint64_t g_window_next = 1;

		// An id of something shared by all pages of the process. Knowing the id is the right to use it, so it can't be
		// guessed; 53 bits, which a JS number holds exactly.
		inline uint64_t secret_id()
		{
			std::random_device random;
			uint64_t id = (uint64_t(random()) << 32 | random()) >> 11;
			return id ? id : 1;
		}

		// VideoFrame pixels of all pages and workers, so transferring a frame passes only its id
		struct frame_store
		{
				std::mutex lock;
				std::unordered_map<uint64_t, html::video_picture> frames;

				static frame_store& get()
				{
					static frame_store s;
					return s;
				}

				uint64_t put(html::video_picture p)
				{
					uint64_t id = secret_id();

					std::lock_guard<std::mutex> guard(lock);
					while(frames.contains(id))
						id = secret_id();

					frames.emplace(id, std::move(p));
					return id;
				}

				bool find(uint64_t id, html::video_picture& out)
				{
					std::lock_guard<std::mutex> guard(lock);
					auto it = frames.find(id);
					if(it == frames.end()) return false;

					out = it->second;
					return true;
				}

				uint64_t clone(uint64_t id)
				{
					html::video_picture p;
					return find(id, p) ? put(std::move(p)) : 0;
				}

				void drop(uint64_t id)
				{
					html::video_picture gone; // freed outside the lock

					std::lock_guard<std::mutex> guard(lock);
					auto it = frames.find(id);
					if(it == frames.end()) return;

					gone = std::move(it->second);
					frames.erase(it);
				}
		};

		inline std::shared_ptr<html::video_codecs> g_video_codecs;
		inline std::function<std::shared_ptr<html::document_container>()> g_worker_container_factory;
		inline std::function<std::shared_ptr<html::rtc_engine>()> g_rtc_engine;

		// canvases given to workers via transferControlToOffscreen: link id -> the page that shows them
		inline std::mutex g_canvas_links_lock;
		inline std::map<uint64_t, std::weak_ptr<net_inbox>> g_canvas_links;

		enum
		{
			vcodec_chunk = 1,   // data: bytes, number: timestamp, flag: key
			vcodec_frame = 2,   // text: frame id, number: timestamp
			vcodec_error = 3,   // data: message
			vcodec_flushed = 4, // sb: flush token
			vcodec_done = 5,    // an encode or decode finished (queue size)
		};

		// One VideoEncoder or VideoDecoder: the codec lives on its own thread, results go to the inbox.
		struct codec_runner
		{
				struct job
				{
						int kind = 0; // 0 encode/decode, 1 flush
						html::video_picture picture;
						html::video_chunk chunk;
						bool key = false;
						int token = 0;
				};

				int id = 0;
				bool encoder = false;
				html::video_codec_config config;
				std::shared_ptr<html::video_codecs> codecs;
				std::shared_ptr<net_inbox> inbox;
				std::mutex lock;
				std::condition_variable cv;
				std::deque<job> jobs;
				bool closing = false;
				int outstanding = 0; // engine thread: jobs not answered yet

				void push(job&& j)
				{
					std::lock_guard<std::mutex> guard(lock);
					jobs.push_back(std::move(j));
					cv.notify_one();
				}

				void close()
				{
					std::lock_guard<std::mutex> guard(lock);
					closing = true;
					jobs.clear();
					cv.notify_one();
				}

				void send(int code, std::string data = {}, double number = 0, bool flag = false, std::string text = {}, int sb = -1)
				{
					net_event e;
					e.kind = net_event::k_vcodec;
					e.op = id;
					e.code = code;
					e.data = std::move(data);
					e.number = number;
					e.flag = flag;
					e.text = std::move(text);
					e.sb = sb;

					inbox->push(std::move(e));
				}

				static void run(std::shared_ptr<codec_runner> self)
				{
					std::string error;
					std::unique_ptr<html::video_encoder> enc;
					std::unique_ptr<html::video_decoder> dec;

					if(self->encoder)
						enc = self->codecs->create_encoder(self->config, error);
					else
						dec = self->codecs->create_decoder(self->config, error);

					if(!enc && !dec)
					{
						self->send(vcodec_error, error.empty() ? "the codec could not be created" : error);
						return;
					}

					for(;;)
					{
						job j;
						{
							std::unique_lock<std::mutex> guard(self->lock);
							self->cv.wait(guard, [&] { return self->closing || !self->jobs.empty(); });
							if(self->closing) break;
							j = std::move(self->jobs.front());
							self->jobs.pop_front();
						}

						std::vector<html::video_chunk> chunks;
						std::vector<html::video_picture> pictures;
						error.clear();

						bool ok;
						if(enc)
							ok = j.kind == 1 ? enc->flush(chunks, error) : enc->encode(j.picture, j.key, chunks, error);
						else
							ok = j.kind == 1 ? dec->flush(pictures, error) : dec->decode(j.chunk, pictures, error);

						for(auto& c : chunks)
							self->send(vcodec_chunk, std::move(c.data), double(c.timestamp), c.key);

						for(auto& p : pictures)
						{
							double ts = double(p.timestamp);
							self->send(vcodec_frame, {}, ts, false, std::to_string(frame_store::get().put(std::move(p))));
						}

						if(!ok)
						{
							self->send(vcodec_error, error);
							break;
						}

						if(j.kind == 1)
							self->send(vcodec_flushed, {}, 0, false, {}, j.token);
						else
							self->send(vcodec_done);
					}
				}
		};

		struct fetch_bridge : fetch_events
		{
				std::shared_ptr<net_inbox> inbox;
				int op;

				fetch_bridge(std::shared_ptr<net_inbox> i, int o) : inbox(std::move(i)), op(o) {}

				void on_head(const fetch_response& head) override
				{
					net_event e;
					e.op = op;
					e.kind = net_event::k_head;
					e.response = head;
					inbox->push(std::move(e));
				}

				void on_data(const char* data, size_t len) override
				{
					net_event e;
					e.op = op;
					e.kind = net_event::k_data;
					e.data.assign(data, len);
					inbox->push(std::move(e));
				}

				void on_finish(const std::string& error) override
				{
					net_event e;
					e.op = op;
					e.kind = net_event::k_end;
					e.data = error;
					inbox->push(std::move(e));
				}
		};

		struct websocket_bridge : websocket_events
		{
				std::shared_ptr<net_inbox> inbox;
				int op;

				websocket_bridge(std::shared_ptr<net_inbox> i, int o) : inbox(std::move(i)), op(o) {}

				void on_open(const std::string& protocol, const std::string& extensions) override
				{
					net_event e;
					e.op = op;
					e.kind = net_event::k_ws_open;
					e.data = protocol;
					e.text = extensions;
					inbox->push(std::move(e));
				}

				void on_message(const std::string& data, bool binary) override
				{
					net_event e;
					e.op = op;
					e.kind = net_event::k_ws_message;
					e.data = data;
					e.flag = binary;
					inbox->push(std::move(e));
				}

				void on_close(int code, const std::string& reason, bool clean, const std::string& error) override
				{
					net_event e;
					e.op = op;
					e.kind = net_event::k_ws_close;
					e.code = code;
					e.text = reason;
					e.flag = clean;
					e.data = error;
					inbox->push(std::move(e));
				}
		};

		struct media_link : html::media_client
		{
				std::shared_ptr<net_inbox> inbox;
				int id;

				media_link(std::shared_ptr<net_inbox> i, int n) : inbox(std::move(i)), id(n) {}

				void media_event(int event, int sb, double number) override
				{
					net_event e;
					e.op = id;
					e.kind = net_event::k_media;
					e.code = event;
					e.sb = sb;
					e.number = number;
					inbox->push(std::move(e));
				}
		};

		// A read past the in-flight request starts a Range request from there; only the engine thread may start it.
		class media_loader : public html::media_resource, public std::enable_shared_from_this<media_loader>
		{
				static constexpr uint64_t k_keep = 256ull << 20;
				static constexpr uint64_t k_lookahead = 2ull << 20; // a read this far ahead of the request waits for it

				std::mutex m_lock;
				std::condition_variable m_cv;
				std::map<uint64_t, std::string> m_spans; // offset -> bytes, non-overlapping
				uint64_t m_kept = 0;
				int64_t m_size = -1;
				std::string m_type;
				bool m_head = false;
				bool m_ranges = true; // server answers Range requests
				bool m_closed = false;
				bool m_failed = false;    // the request ended with an error
				uint64_t m_failed_at = 0; // offset that request started at
				uint64_t m_req_at = 0;    // offset of the in-flight request
				bool m_active = false;
				uint64_t m_pos = 0;  // offset of its next byte
				uint64_t m_span = 0; // the span it extends
				bool m_has_span = false;
				int m_gen = 0;
				uint64_t m_host_id = 0;
				bool m_wanted = false;
				uint64_t m_want_at = 0;
				uint64_t m_last_read = 0;
				// set before the first request
				std::string m_origin; // the page's; empty: not set yet
				bool m_cors = false;  // the element has a crossorigin attribute
				bool m_credentials = false;
				bool m_tainted = false; // another origin's data, not shared with the page
				std::string m_refused;  // why the CORS check failed

				bool cross_origin(const std::string& u) const
				{
					return cors::scheme_of(u) != "data" && (m_origin == "null" || cors::origin_of(u) != m_origin);
				}

				// false: the page may not have this answer
				bool check_access(const fetch_response& head)
				{
					std::string final_scheme = cors::scheme_of(head.final_url);
					bool cross = cross_origin(url) || ((final_scheme == "http" || final_scheme == "https") && cross_origin(head.final_url));
					if(!cross) return true;

					if(m_cors) return cors::check_response(head.headers, request_origin(), m_credentials, m_refused);

					// a later part from another origin, after the page was let read the first
					if(m_head && !m_tainted) return false;

					m_tainted = true;
					return true;
				}

				struct fetch : fetch_events
				{
						std::weak_ptr<media_loader> loader;
						int gen;

						fetch(std::weak_ptr<media_loader> l, int g) : loader(std::move(l)), gen(g) {}

						void on_head(const fetch_response& head) override
						{
							if(auto l = loader.lock()) l->on_head(gen, head);
						}

						void on_data(const char* data, size_t len) override
						{
							if(auto l = loader.lock()) l->on_data(gen, data, len);
						}

						void on_finish(const std::string& error) override
						{
							if(auto l = loader.lock()) l->on_finish(gen, error);
						}
				};

				// "bytes 100-199/1000": first offset and total size (-1 for "*")
				static bool content_range(const std::string& v, uint64_t& first, int64_t& total)
				{
					const char* p = v.c_str();
					while(*p == ' ')
						p++;
					if(_strnicmp(p, "bytes", 5) != 0) return false;
					p += 5;

					char* end = nullptr;
					first = strtoull(p, &end, 10);
					if(end == p || *end != '-') return false;

					const char* slash = strchr(end, '/');
					if(!slash) return false;

					total = slash[1] == '*' ? -1 : static_cast<int64_t>(strtoll(slash + 1, nullptr, 10));
					return true;
				}

				void evict()
				{
					while(m_kept > k_keep && m_spans.size() > 1)
					{
						auto far = m_spans.end();
						uint64_t dist = 0;
						for(auto it = m_spans.begin(); it != m_spans.end(); ++it)
						{
							if(m_has_span && it->first == m_span) continue;

							uint64_t end = it->first + it->second.size();
							uint64_t d = end <= m_last_read ? m_last_read - end : it->first > m_last_read ? it->first - m_last_read : 0;

							if(far == m_spans.end() || d > dist)
							{
								far = it;
								dist = d;
							}
						}

						if(far == m_spans.end()) break;

						m_kept -= far->second.size();
						m_spans.erase(far);
					}
				}

			public:
				const int id;
				const std::string url;

				media_loader(int n, std::string u) : id(n), url(std::move(u)) {}

				bool has_access() const { return !m_origin.empty(); }

				// page_origin: engine::impl::page_origin; crossorigin: the element's attribute or null
				void set_access(const std::string& page_origin, const char* crossorigin)
				{
					m_origin = page_origin.empty() ? "null" : page_origin;
					m_cors = crossorigin != nullptr;
					m_credentials = crossorigin && _stricmp(crossorigin, "use-credentials") == 0;
				}

				// as in the Origin header
				std::string request_origin() const { return m_origin == "file://" ? "null" : m_origin; }

				bool tainted()
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return m_tainted;
				}

				std::string refused()
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return m_refused;
				}

				void set_bytes(std::string&& bytes, const std::string& type)
				{
					std::lock_guard<std::mutex> guard(m_lock);
					m_size = static_cast<int64_t>(bytes.size());
					m_type = type;
					m_head = true;
					m_kept = bytes.size();
					if(!bytes.empty()) m_spans[0] = std::move(bytes);
				}

				// Player threads.
				int64_t read(uint64_t offset, void* buf, size_t len) override
				{
					std::unique_lock<std::mutex> lock(m_lock);
					for(;;)
					{
						if(m_closed) return -1;

						m_last_read = offset;

						auto it = m_spans.upper_bound(offset);
						if(it != m_spans.begin())
						{
							--it;
							uint64_t end = it->first + it->second.size();
							if(offset < end)
							{
								size_t n = static_cast<size_t>(std::min<uint64_t>(len, end - offset));
								memcpy(buf, it->second.data() + (offset - it->first), n);
								return static_cast<int64_t>(n);
							}
						}

						if(m_size >= 0 && offset >= static_cast<uint64_t>(m_size)) return 0;

						bool coming = m_active && offset >= m_pos && (!m_ranges || offset - m_pos < k_lookahead);
						if(!coming)
						{
							if(m_failed && (!m_ranges || m_failed_at == offset)) return -1;
							if(!m_wanted || m_want_at != offset)
							{
								m_wanted = true;
								m_want_at = offset;
								if(m_inbox)
								{
									net_event e;
									e.op = id;
									e.kind = net_event::k_media_fetch;
									m_inbox->push(std::move(e));
								}
							}
						}

						m_cv.wait(lock);
					}
				}

				int64_t size() override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return m_size;
				}

				std::string content_type() override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return m_type;
				}

				void close() override
				{
					{
						std::lock_guard<std::mutex> guard(m_lock);
						m_closed = true;
					}
					m_cv.notify_all();
				}

				// Engine thread.
				std::shared_ptr<net_inbox> m_inbox;

				void start(host* h)
				{
					uint64_t offset = 0;
					uint64_t cancel = 0;
					int gen = 0;

					{
						std::lock_guard<std::mutex> guard(m_lock);
						if(m_closed) return;
						if(m_head && !m_wanted) return;

						offset = m_wanted ? m_want_at : 0;
						m_wanted = false;

						if(m_head && !m_ranges && m_active) return;
						if(!m_ranges) offset = 0;

						cancel = m_active ? m_host_id : 0;
						gen = ++m_gen;
						m_active = true;
						m_failed = false;
						m_pos = offset;
						m_req_at = offset;
						m_has_span = false;
						m_host_id = 0;
					}

					if(cancel) h->fetch_cancel(cancel);

					fetch_request req;
					req.url = url;
					req.initiator = "media";
					req.headers.emplace_back("Range", "bytes=" + std::to_string(offset) + "-");
					req.headers.emplace_back("Accept", "*/*");

					if(m_cors)
					{
						const bool cross = cross_origin(url);
						req.mode = "cors";
						req.origin = m_origin;
						req.credentials = m_credentials ? "include" : cross ? "omit" : "same-origin";
						if(cross) req.headers.emplace_back("Origin", request_origin());
					}

					uint64_t id = 0;
					if(h->fetch_start(id, req, std::make_shared<fetch>(weak_from_this(), gen)))
					{
						std::lock_guard<std::mutex> guard(m_lock);
						if(gen == m_gen)
							m_host_id = id;
						else
							h->fetch_cancel(id);
					}
					else
					{
						{
							std::lock_guard<std::mutex> guard(m_lock);
							if(gen == m_gen)
							{
								m_active = false;
								m_failed = true;
								m_failed_at = m_req_at;
							}
						}
						m_cv.notify_all();
						on_head(gen, fetch_response()); // lets the player know about the failure
					}
				}

				void cancel(host* h)
				{
					uint64_t id = 0;
					{
						std::lock_guard<std::mutex> guard(m_lock);
						if(m_active) id = m_host_id;
						m_active = false;
						m_gen++;
					}

					close();
					if(id) h->fetch_cancel(id);
				}

				bool head_ok()
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return m_head && !m_failed;
				}

				// Host threads.
				void on_head(int gen, const fetch_response& head)
				{
					bool first = false;
					{
						std::lock_guard<std::mutex> guard(m_lock);
						if(gen != m_gen) return;

						const bool answered = head.status >= 200 && head.status < 300 && check_access(head);

						if(answered && head.status == 206)
						{
							uint64_t first_byte = 0;
							int64_t total = -1;
							for(const auto& hd : head.headers)
							{
								if(_stricmp(hd.first.c_str(), "content-range") == 0 && content_range(hd.second, first_byte, total))
								{
									m_pos = first_byte;
									if(total >= 0) m_size = total;
								}
							}
							m_ranges = true;
						}
						else if(answered)
						{
							m_ranges = false;
							m_pos = 0;
							for(const auto& hd : head.headers)
							{
								if(_stricmp(hd.first.c_str(), "content-length") == 0)
								{
									long long n = strtoll(hd.second.c_str(), nullptr, 10);
									if(n >= 0) m_size = n;
								}
							}
						}
						else
						{
							m_failed = true;
							m_failed_at = m_req_at;
							m_active = false;
						}

						if(!m_head)
						{
							first = true;
							m_head = true;
							m_type = head.content_type;
						}
					}

					m_cv.notify_all();

					if(first && m_inbox)
					{
						net_event e;
						e.op = id;
						e.kind = net_event::k_media_head;
						m_inbox->push(std::move(e));
					}
				}

				void on_data(int gen, const char* data, size_t len)
				{
					{
						std::lock_guard<std::mutex> guard(m_lock);
						if(gen != m_gen || !len || m_failed) return;

						// A span that starts before the new bytes and reaches into them (a 200 that starts again at 0, a
						// server that answered another range) is cut at m_pos; its part after them stays a span of its own
						if(auto lb = m_spans.lower_bound(m_pos); lb != m_spans.begin())
						{
							auto p = std::prev(lb);
							uint64_t end = p->first + p->second.size();
							if(end > m_pos && !(m_has_span && p->first == m_span))
							{
								std::string tail;
								if(end > m_pos + len) tail = p->second.substr(static_cast<size_t>(m_pos + len - p->first));

								p->second.resize(static_cast<size_t>(m_pos - p->first));
								m_kept -= end - m_pos;
								if(!tail.empty())
								{
									m_kept += tail.size();
									m_spans[m_pos + len] = std::move(tail);
								}
							}
						}

						for(auto it = m_spans.lower_bound(m_pos); it != m_spans.end() && it->first < m_pos + len;)
						{
							if(m_has_span && it->first == m_span)
							{
								++it;
								continue;
							}

							m_kept -= it->second.size();
							it = m_spans.erase(it);
						}

						if(!m_has_span)
						{
							auto it = m_spans.lower_bound(m_pos);
							if(it != m_spans.begin() && std::prev(it)->first + std::prev(it)->second.size() == m_pos)
							{
								m_span = std::prev(it)->first;
							}
							else
							{
								m_span = m_pos;
								m_spans[m_span];
							}
							m_has_span = true;
						}

						m_spans[m_span].append(data, len);
						m_pos += len;
						m_kept += len;
						if(m_kept > k_keep) evict();
					}
					m_cv.notify_all();
				}

				void on_finish(int gen, const std::string& error)
				{
					{
						std::lock_guard<std::mutex> guard(m_lock);
						if(gen != m_gen) return;

						m_active = false;
						if(!error.empty())
						{
							m_failed = true;
							m_failed_at = m_req_at;
						}
						else if(m_size < 0 && !m_ranges)
							m_size = static_cast<int64_t>(m_pos);
					}

					m_cv.notify_all();
				}
		};
	} // namespace detail

	using namespace detail;

	// Shared by a page and its worker thread.
	struct worker_link
	{
			std::mutex mutex;
			std::condition_variable cv;
			std::deque<std::string> messages;       // serialized (lh.serialize), from the page
			bool woken = false;                     // worker's network events are waiting (host::wake)
			std::atomic<bool> terminated{false};    // Worker.terminate() or the page is gone; scripts stop
			std::atomic<bool> busy{true};           // worker has work to do; run_until_idle waits for it
			std::atomic<bool> canvases_lost{false}; // see engine::canvases_lost
			std::shared_ptr<net_inbox> page;        // events for the page
			int op = 0;                             // worker's id in the page

			void post_to_page(net_event&& e)
			{
				e.op = op;
				page->push(std::move(e));
			}

			void notify()
			{
				{
					std::lock_guard<std::mutex> guard(mutex);
					woken = true;
				}
				cv.notify_all();
			}
	};

	struct engine::impl
	{
			jsb::runtime* rt = nullptr;
			std::unique_ptr<jsb::runtime> own_rt;
			v8::Global<v8::Context> v8ctx;

			context cx() const { return rt ? rt->local(v8ctx) : context(); }

			jsb::scope enter() const { return jsb::scope(rt, v8ctx); }

			// creates no handles, so callable outside a scope
			bool alive() const { return rt && !v8ctx.IsEmpty(); }

			jsb::wrapper_class* nodes = nullptr;
			std::unique_ptr<jsb::wrapper_class> own_nodes;
			document::ptr doc;
			host* h = nullptr;
			std::string url;
			// Frames share root_frame's runtime. Removed ones stay in dead_frames, as scripts may hold them, and are emptied
			// once their context is collected.
			impl* parent_frame = nullptr;
			impl* root_frame = this;
			// On root_frame: element bytes reported to its isolate as external memory (report_dom_memory)
			int64_t dom_reported = 0;
			int64_t dom_told = 0;        // the bytes made since the last full collection, as of the last report
			bool dom_frame_left = false; // since then a frame went away: its elements are garbage
			uint64_t dom_made_at_gc = 0; // cell_cache::made_bytes() as the last full collection began
			bool dom_gc_hook = false;
			std::weak_ptr<element> frame_element;
			// On root_frame: the frame of the page that has the focus (null: none, after it was removed), and whether the
			// view has the keyboard focus (engine::view_focus). Each frame's document has its own focused element.
			impl* focus_frame = this;
			bool view_focused = false;
			bool contains_frame(const impl* f) const;
			void move_frame_focus(impl* to);
			void frame_window(bool on);
			// performance.memory's last reading, on root_frame: Chrome reads the heap at most every 50 ms
			double mem_used = 0;
			double mem_total = 0;
			std::chrono::steady_clock::time_point mem_time{};
			std::vector<impl*> child_frames;
			// left the parent's list; parent_frame must not be used
			bool detached = false;
			// its <iframe> left the document: the window acts as a removed frame's from then on (dom.js 'detach')
			bool window_detached = false;
			std::vector<std::unique_ptr<impl>> dead_frames;
			// on root_frame: one of them lost its context since free_collected_frames
			bool frames_collected = false;
			void let_go();
			void free_collected_frames();

			// on root_frame: when collect_garbage ran last, or was asked for
			std::chrono::steady_clock::time_point collected{};
			bool may_collect(bool more) const;
			// V8's own tasks for a few ms, then the documents of frames it found dead
			void collect_garbage(double budget_ms);
			engine* owner = nullptr;
			std::vector<std::pair<std::weak_ptr<element>, std::unique_ptr<engine>>> blank_frames;
			std::shared_ptr<const csp::policy_set> csp;

			// <iframe sandbox> flags, capped by the enclosing frame's; 0 = not sandboxed
			enum
			{
				sb_on = 1,
				sb_same_origin = 2,
				sb_scripts = 4,
				sb_top = 8,
				sb_popups = 16,
				sb_forms = 32,
				sb_modals = 64,
				sb_downloads = 128,
			};

			int sandbox = 0;
			bool sandboxed(int allow) const;
			bool forms_blocked() const;
			static int parse_sandbox(const char* attr);
			int devtools_calls = 0;
			// WebAuthn requests sent to the host and not answered yet: cancelled when the document goes
			std::set<uint64_t> webauthn_pending;

			// not origin-clean; kept by the root frame
			std::set<std::pair<const document_container*, uint_ptr>> tainted_canvases;
			// false: a canvas with this image in it can't be read
			bool image_clean(const std::string& image_url) const;
			void taint_canvas(uint_ptr id);
			bool canvas_tainted(uint_ptr id) const;

			std::map<std::string, global> protos; // tag name -> prototype; "*" default, "#text", "#comment"
			// wrapper templates (wrapper_class::make_ctor) by the element's tag (text and comment nodes: -1, -2), and one per
			// prototype object: elements sharing a prototype (all custom tags on "*") share one map
			std::unordered_map<int, v8::Global<v8::ObjectTemplate>> proto_ctors;
			// the last ctor_for answer (a loop makes one kind of element); map nodes stay put until clear()
			int last_ctor_key = -100; // no key (keys are -2, -1, tag ids)
			const v8::Global<v8::ObjectTemplate>* last_ctor = nullptr;
			std::vector<std::pair<global, v8::Global<v8::ObjectTemplate>>> ctor_by_proto;
			// of a NodeList and of an HTMLCollection
			std::array<v8::Global<v8::ObjectTemplate>, 2> list_templates;
			std::map<std::string, std::string> import_map; // <script type="importmap">: specifier -> URL
			std::unordered_map<std::string, css_selector::vector> selectors;

			const css_selector::vector& selector(const std::string& text) { return selector_entry(text).second; }

			const std::pair<const std::string, css_selector::vector>& selector_entry(const std::string& text);

			// a selector a script asked for, in selectors; an empty list: not valid
			struct query_text
			{
					const std::string* text = nullptr;
					const css_selector::vector* list = nullptr;
					bool cacheable = false; // no pseudo-class: states change without DOM changes
			};

			// the last ones by the script's own string, which code gives again on every call
			struct query_slot
			{
					v8::Global<v8::String> str;
					query_text query;
			};

			std::array<query_slot, 16> query_slots;

			query_text query_of(const std::string& text);
			query_text query_of(const context& cx, v8::Local<v8::String> text);
			void forget_query_texts();
			global root_wrapper;
			global dispatch_fn;        // __yhDispatch(target, type, init) -> prevented
			global hook_fn;            // __yhHook(name, ...args)
			global fast_fallbacks;     // __yhFastFallbacks: the functions the native members replaced (30-fast.js)
			global list_parts;         // __yhLists: the lists' prototypes and dom.js's listNodes()
			global custom_changed;     // __yhCustomChanged(el, name, old, value): calls an element's attributeChangedCallback
			global document_obj;       // this window's document object: the root element's parentNode
			string_cache attr_strings; // the native members' attribute texts
			global frame_window_fn;    // __yhFrameWindow(iframe, indexed): its window, without the page's contentWindow getter

			std::vector<timer_entry> timers;
			int next_timer_id = 1;
			// our own tasks count down from -1: a page's first setTimeout gets 1, as in Chrome
			int next_task_id = -1;
			std::vector<std::pair<int, global>> rafs;
			std::vector<std::pair<int, global>>* running_rafs = nullptr; // the frame being run; a cancelled callback is empty
			bool observing = false;
			bool observers_dirty = false;
			std::atomic<bool> focus_fixup_due{false}; // engine::focus_unfocusable, run by run_tasks
			bool script_animated = false;             // Element.animate() changed, see flush_script_animations
			engine::test_input_fn test_input;
			int next_raf_id = 1;
			int next_own_raf_id = -1; // ours (lh.raf(fn, true)): out of the page's numbers
			int timer_nesting = 0;    // level of the currently running timer

			bool frozen = false;
			bool background = false; // root_frame only: the tab is hidden (set_background)
			double virtual_now = 0;
			std::chrono::steady_clock::time_point origin = std::chrono::steady_clock::now();
			std::chrono::steady_clock::time_point task_start;
			unsigned interrupt_counter = 0;
			bool interrupt_reported = false; // once per task

			int depth = 0; // nesting of calls into JS
			int tasks = 0; // root only: running tasks of its document and frames
			bool changed_layout = false;
			// changes a shown page made before its deferred scripts were done
			bool changed_loading = false;
			bool changed_loading_layout = false;
			uint32_t dom_generation = 0;

			// who dom.js must tell of an insert (lh.treeWatch)
			enum
			{
				watch_observers = 1,
				watch_shadow = 2,
				watch_ranges = 4,
				watch_custom = 8,
				watch_popovers = 16,   // one is open
				watch_attr_nodes = 32, // Attr objects were made
				watch_iterators = 64,  // a NodeIterator follows the removals
				watch_names = 128,     // some elements have names of their own (createElementNS), or are in an XML document
				watch_loaded = 256     // the document's own sheets had their load events
			};

			int tree_watch = 0;
			bool data_kinds = false; // some texts are CDATA sections, some comments instructions: the script knows which
			// child list changes only, so style writes don't invalidate childNodes
			uint32_t child_generation = 0;
			uint32_t img_generation = 0;
			static bool has_image(const element::ptr& el);
			void attr_of_image(const element::ptr& el, const std::string& name);
			std::unordered_map<std::string, std::weak_ptr<element>> named_index;
			uint32_t named_generation = UINT32_MAX;
			// tree and attribute changes, not style writes
			uint32_t tree_generation = 0;
			std::unordered_map<std::string, std::weak_ptr<element>> id_index;
			// Inserted subtrees are indexed on next use; a removed element's stale entry triggers a full walk.
			std::vector<element::ptr> named_pending;
			bool named_pending_overflow = false;

			// data-* attributes that scripts keep asking for with [name="value"]: value -> elements. An entry may be stale, so
			// the selector is still matched.
			struct attr_index
			{
					std::string name;
					std::unordered_map<std::string, std::vector<std::weak_ptr<element>>> by_value;
			};

			std::vector<attr_index> attr_indexes;
			std::vector<std::pair<std::string, int>> attr_asked; // how often, before a name gets its index
			int attr_added = 0;                                  // since the last full walk
			bool attr_walk = false;                              // the next use walks the whole document
			std::vector<std::weak_ptr<element>> attr_pending;    // came into the document since the last use
			void index_attr(attr_index& index, const element::ptr& el, const std::string& text);
			void index_attrs(const element::ptr& root);
			void update_attr_indexes();
			// false: this name has no index
			bool attr_candidates(const std::string& name, const std::string& text, std::vector<element::ptr>& out);

			std::unordered_set<std::string> named_duplicates; // keys shared by several elements, where order matters
			// the lengths (UTF-16 units, 63 and up in bit 63) of the names and ids of the elements that document.<name> can
			// give, as indexed: kept until the next full walk, so a removed element's bit may stay
			uint64_t document_named_lengths = 0;

			static int utf16_length(const char* s);
			// The document's named elements as its own properties (jsb::runtime::define_document_item), kept in step with
			// the tree after each change made from script and before each task: the names defined, in the order Chrome's
			// come (as their elements came: an image's id before its name), and the names the index met since the last
			// sync. doc_items_check: something may have taken a name away, so each defined name is looked up again.
			std::vector<std::string> doc_items;
			std::unordered_set<std::string> doc_items_set;
			std::vector<std::string> doc_items_seen;
			bool doc_items_check = false;
			uint32_t doc_items_generation = UINT32_MAX;
			void sync_document_items();

			// n_insert_before's result: inserted; the parent is in its document; what came in may hold a script, link or
			// style (the scripts look for them only then)
			enum insert_flag
			{
				insert_ok = 1,
				insert_connected = 2,
				insert_has_elements = 4,
			};

			// syncs when the native it is made in returns, whichever way it returns
			struct items_sync
			{
					impl* m;

					~items_sync()
					{
						if(m->doc_items_generation != m->tree_generation) m->sync_document_items();
					}
			};

			static uint64_t length_bit(int length) { return uint64_t(1) << (length < 63 ? length : 63); }

			void note_document_named(const char* key) { document_named_lengths |= length_bit(utf16_length(key)); }

			bool document_named_length(int length);

			void note_tree(const element::ptr& root);

			static bool precedes(const element::ptr& a, const element::ptr& b);

			static bool has_key(const element::ptr& el, const std::string& key, bool named);

			void index_key(std::unordered_map<std::string, std::weak_ptr<element>>& index, const char* key, const element::ptr& el,
			               bool incremental, bool named);

			void index_subtree(const element::ptr& root, bool incremental);

			void update_named_index(bool full = false);

			element::ptr named_lookup(const std::string& key, bool named);
			bool changed_paint = false;
			bool loading = false;
			bool scripts_done = false;
			// left by run_parser_scripts for run_tasks; load waits for them
			std::vector<element::ptr> deferred_scripts;
			size_t deferred_next = 0;
			bool deferred_pending = false;
			bool load_pending = false;
			// the document's load event has fired; load_report: the frame's owner waits for it to fire its iframe's
			// load (as Chrome's does: after the scripts the frame's own scripts inserted)
			bool load_fired = false;
			bool load_report = false;
			void report_frame_load();
			void run_parser_script(const element::ptr& script);
			// true when all ran (then DOMContentLoaded, and load if document_loaded() was already called)
			bool run_deferred(std::chrono::steady_clock::time_point deadline);
			std::chrono::steady_clock::time_point deferred_start;
			double deferred_module_ms = 0;
			unsigned deferred_module_count = 0;

			struct cors_state
			{
					std::string mode;   // empty = no policy (engine's own requests)
					std::string origin; // page's origin
					std::string url;    // request URL
					std::string method;
					std::string initiator = "fetch"; // for console messages
					std::string redirect;
					bool credentials = false;        // credentials mode is "include"
					bool cross = false;              // cross-origin URL
					bool opaque = false;             // response to a cross-origin no-cors request
					bool preflight = false;          // preflight in progress; the main request waits
					std::vector<std::string> unsafe; // headers that required the preflight
					fetch_request main;
					int preflight_status = 0;
					bool preflight_head = false;
					cors::header_list preflight_headers;
			};

			struct net_op
			{
					uint64_t host_id = 0;
					bool websocket = false;
					bool keepalive = false;              // not cancelled when the engine goes away
					std::shared_ptr<worker_link> worker; // a page's worker (no network request)
					std::shared_ptr<cors_state> cors;
			};

			std::shared_ptr<worker_link> worker_self;
			bool worker_closing = false;
			std::shared_ptr<net_inbox> inbox = std::make_shared<net_inbox>();
			std::map<int, net_op> net_ops;
			int next_net_op = 1;
			int pending_fetches = 0;
			int open_sockets = 0;
			std::vector<std::pair<global, global>> rejections;

			double now() const;

			static impl* self(const context& ctx);

			static bool hidden(const element::ptr& el) { return hidden(el.get()); }

			static bool hidden(const element* el);

			// of an element the engine makes for itself
			static bool internal_tag(string_id tag) { return tag >= __tag_before_ && tag <= __tag_backdrop_; }

			element::ptr frame_at(uint32_t index);

			element::ptr document_named(const std::string& key);

			element::ptr window_named(const char* name);

			static node_data* data_of(const element::ptr& el);

			node_data* node_of(const value& v) const;

			element::ptr unwrap(const value& v) const;

			static bool is_custom_element_name(const char* name);

			value proto_for(const element::ptr& el);

			v8::Local<v8::ObjectTemplate> ctor_for(const element::ptr& el);
			void note_instruction(const context& c, const value& obj, const element& el);

			// V8 sees only the small wrappers, not the elements behind them, so it collected dropped elements in batches of
			// 200k-1M (100-700 MB of them between two collections), each going through fresh allocator pages. Here the
			// elements made on this thread since the last full collection count: past a budget of max(a fixed part, the
			// elements kept through it), as V8 grows its own heap, they go to the root frame's isolate as external memory, and
			// V8 collects. The page thread's cell_cache keeps such a batch for the next one.
			// The fixed part is smallest where marking holds nothing up (dom_point), and largest inside a script.
			// Neither the live bytes (cppgc frees the dropped elements a sweep after the collection, so V8 took them for
			// live memory and raised its limit after each collection: 52, 58, 78 ... 417 MB) nor every allocation (V8's
			// limit for external memory that falls back to 0 is about 16 MB: a collection every 40k elements, 30 ms).
			// gc_prologue takes the report back as a full collection begins.
			static inline thread_local uint64_t t_dom_seen = 0;
			static void dom_gc_prologue(v8::Isolate* iso, v8::GCType, v8::GCCallbackFlags, void* data);
			enum class dom_point
			{
				script,
				between, // two tasks
				pause,   // no task is due soon
			};
			void report_dom_memory(dom_point at = dom_point::script);

			value wrap(const element::ptr& el);

			void link(const element::ptr& parent, const element::ptr& child);
			void unlink(const element::ptr& parent, const element::ptr& child);

			void frames_unlinked(const element::ptr& root);

			void detach_window();

			static void node_finalize(jsb::wrapper_base* d);
			static void free_dropped_elements();

			static void node_links(jsb::wrapper_base* d, void (*fn)(jsb::wrapper_base* other, void* arg), void* arg);

			static void list_finalize(jsb::wrapper_base* d);
			static void leave_lists(node_data* nd);
			static void list_links(const node_data* nd, void (*fn)(jsb::wrapper_base* other, void* arg), void* arg);
			static jsb::wrapper_base* list_owner(jsb::wrapper_base* d);
			static list_data* list_of(v8::Isolate* iso, const v8::Local<v8::Value>& v);
			static impl* list_home(v8::Isolate* iso, const v8::Local<v8::Object>& obj);
			static element* list_named(const std::vector<element::ptr>& items, std::string_view name);
			static void ret_node(impl* m, v8::ReturnValue<v8::Value> ret, element* el);

			void collect_list(const list_data* l, element* root, bool shadows, std::vector<element::ptr>& found);
			bool ask_list(const v8::Local<v8::Object>& obj, const list_data* l, std::vector<element::ptr>& found);
			const std::vector<element::ptr>* list_items(const v8::Local<v8::Object>& obj, list_data* l);
			bool list_names(const v8::PropertyCallbackInfo<v8::Array>& info, const std::vector<element::ptr>& items) const;
			v8::Local<v8::ObjectTemplate> list_template(const context& c, bool named);
			value live_list(const context& c, node_data* owner, list_kind kind, std::string key);

			template<class T, class F>
			static v8::Intercepted ask(const v8::PropertyCallbackInfo<T>& info, F&& answer);

			template<class F>
			static void list_member(const v8::FunctionCallbackInfo<v8::Value>& info, F&& answer);

			static value n_live_list(const args& in);
			static void list_length(const v8::FunctionCallbackInfo<v8::Value>& info);
			static void list_item(const v8::FunctionCallbackInfo<v8::Value>& info);

			static bool is_piece(const element::ptr& el);

			std::vector<element::ptr> child_nodes(const element::ptr& parent);

			// the child's position: the list links through its children, no search
			static child_list::const_iterator find_child(const child_list& list, const element::ptr& el) { return list.find(el.get()); }

			std::vector<element::ptr> run_pieces(const element::ptr& first);

			std::string run_text(const element::ptr& first);

			void set_script_text(const element::ptr& el, el_script* script, const std::string& text);

			element::ptr make_piece(const std::string& text);

			elements_list make_pieces(const std::string& text) { return elements_list{make_piece(text)}; }

			void repoint(node_data* nd, const element::ptr& el);

			// boxes: repainted areas are known, else everything repaints; tree: child lists may have changed
			__declspec(noinline) void changed(bool layout, bool boxes = false, bool tree = true)
			{
				if(!boxes) note_unknown_damage(_ReturnAddress());

				dom_generation++;
				if(tree) child_generation++;

				if(observing && !observers_dirty)
				{
					observers_dirty = true;
					if(h) h->animation_frames_requested();
				}

				if(layout)
					changed_layout = true;
				else
					changed_paint = true;

				if(!layout && !boxes && doc) doc->mark_paint_all();
				if(layout && !boxes && doc) doc->mark_layout_damage_unknown();
			}

			static std::shared_ptr<el_svg> svg_of(const element::ptr& el);

			// svg markup is rebuilt once per task, even while detached
			struct dirty_svg
			{
					std::weak_ptr<el_svg> svg;
					bool boxes = false;   // the <svg> itself changed: its box may too
					bool no_html = false; // looked through since the last change
			};

			std::vector<dirty_svg> dirty_svgs;
			// itself: el was made or its own attributes changed, not only what is in it
			void svg_changed(const element::ptr& el, bool itself = false);
			// boxes_only: leaves the SVGs whose change can't move a box of the page
			void flush_svgs(bool boxes_only = false);

			static bool connected(const element::ptr& el);

			void connect_frames(const element::ptr& root);

			// Per task; only selectors without pseudo-classes, since states change without DOM changes.
			struct cached_query
			{
					std::weak_ptr<element> root;
					const css_selector::vector* list;
					int32_t scope;
					bool all;
					std::vector<element::ptr> found;
			};

			// What querySelectorAll('.x') found under an element, in tree order. It outlives tasks and changes: a found element
			// may have left or lost the class since, but none came in while the list is fresh.
			struct class_list
			{
					std::weak_ptr<element> root;
					string_id name = empty_id;
					bool fresh = false;
					int wasted = 0; // times in a row it was made and not used
					std::vector<std::weak_ptr<element>> found;
					// what the script got, until an element leaves or loses the class, or the next task: it holds the elements
					v8::Global<v8::Array> answer;

					// a weak pointer keeps the memory of its element
					void stale()
					{
						answer.Reset();
						fresh = false;
						found.clear();
					}
			};

			std::vector<class_list> class_lists;
			// child_generation without the changes that note_classes() was told of: another one ends all lists
			uint32_t class_generation = 0;
			uint32_t noted_children = 0;
			class_list* kept_classes(const element::ptr& root, string_id name);
			class_list& make_class_list(const element::ptr& root, string_id name);
			// a subtree came into the document
			void note_classes(const element::ptr& root);
			void note_class_change(const element::ptr& el, const id_list& old);
			// a subtree left its parent
			void note_classes_gone(const element::ptr& root);
			void forget_class_answers();
			// the list that answers querySelectorAll(q) of el: q is one class and nothing else
			class_list* class_answer(const element::ptr& el, const query_text& q, int32_t scope);

			std::vector<cached_query> query_cache;
			std::vector<std::pair<const element*, child_list::const_iterator>> query_walk; // query()'s stack, kept for its memory
			uint32_t query_cache_dom = 0;
			uint32_t query_cache_shadow = 0;

			std::vector<document::ptr> style_tasks;
			// On root_frame: the documents whose style cache is kept until its task ends. A script can click in a frame of the
			// page many times, each click a task of the frame's.
			std::vector<document::ptr> held_styles;

			// Keeps the style cache of this frame's document until the task of the page ends. Nothing outside a task.
			void hold_styles();
			void begin_task();

			// detached images whose src, srcset or sizes changed in this task; loaded at the end of it
			std::vector<std::weak_ptr<element>> detached_images;
			void queue_detached_image(const element::ptr& el);
			void load_detached_images();

			void end_task();
			void report_changes();

			void flush_frames(impl* except);

			impl* frame_of(const element::ptr& el) const;
			// also a frame of another document of the tab
			impl* tree_frame_of(const element::ptr& el) const;
			// that many levels up, null past the top
			impl* ancestor(int level);
			impl* impl_of(const document::ptr& d);
			// the engine of the document el is in now, which a script may have moved it to
			impl* engine_of(const element::ptr& el);

			// the children of el change: its engine's live lists are read again if that is another frame's
			void note_children_of(const element::ptr& el);

			// the engine to change el's content with: the one of its document, not of the window its methods are from
			impl* engine_to_change(const element::ptr& el);
			bool same_origin(const impl* other) const;

			void run_jobs();

			std::string exception_text(const value& exc);

			void report_exception(const value& exc);

			void report_exception(const try_catch& tc);

			void call(const value& fn, const value& this_val, int argc, const value* argv);

			value frame_window(const value& iframe, bool indexed);

			value hook(const char* name, int argc = 0, const value* argv = nullptr);

			static std::string bytes_of(const context& ctx, const value& v, bool* threw = nullptr);

			static value header_array(const context& ctx, const std::vector<std::pair<std::string, std::string>>& headers);

			std::string page_origin() const;

			void cors_blocked(const cors_state& st, const std::string& reason);

			bool prepare_request(fetch_request& req, cors_state& st, fetch_request& pf, std::string& error);

			bool preflight_passed(cors_state& st, int status, const cors::header_list& headers, const std::string& error);

			bool check_head(cors_state& st, fetch_response& head);

			bool process_net(std::chrono::steady_clock::time_point deadline = std::chrono::steady_clock::time_point::max());

			struct media_rec
			{
					std::weak_ptr<el_media> el;
					std::weak_ptr<media_player> player;
					std::shared_ptr<media_loader> loader;
					bool running = false;
					double live_until = 0;
					int quiet_volume = 0;                      // volumechange events caused by tab mute
					double idle_since = 0;                     // paused, with no activity since
					double hidden_since = 0;                   // playing unseen (hidden tab, off screen), not suspended yet
					bool offscreen = false;                    // scrolled out of the view (set_media_shown)
					bool tainted = false;                      // the source is another origin's and not shared with this page (CORS)
					bool stale = false;                        // a tainted source is replaced; its last frames and sound may still come
					bool sourced = false;                      // the player has the new source
					std::shared_ptr<std::atomic<bool>> silent; // for the element's sound in Web Audio

					void drop_source();
					void set_source(bool foreign);
					void update_silence();
			};

			// dev is declared after g, so the output thread stops before the graph goes
			struct audio_ctx
			{
					std::shared_ptr<webaudio::graph> g;
					std::unique_ptr<html::audio_device> dev;
					bool offline = false;
					std::map<int, std::shared_ptr<const webaudio::buffer_data>> buffers;
					int next_buffer = 1;
					std::shared_ptr<webaudio::worklet_pipe> worklet;
					std::shared_ptr<worker_link> worklet_link;
					int worklet_op = 0;
					audio_ctx() = default;
					audio_ctx(audio_ctx&&) = default;
					audio_ctx& operator=(audio_ctx&&) = default;

					~audio_ctx()
					{
						if(worklet)
						{
							worklet->closed = true;
							std::lock_guard<std::mutex> guard(worklet->lock);
							worklet->cv.notify_all();
						}

						if(worklet_link)
						{
							worklet_link->terminated = true;
							worklet_link->notify();
						}
					}
			};

			std::map<int, audio_ctx> audio;
			std::map<std::pair<int, int>, std::unique_ptr<eme::cenc_stream>> eme_streams;
			std::map<int, eme::key_store> eme_keys;
			int next_audio = 1;
			int audio_jobs = 0; // offline renders and decodes in progress
			// kept by the root frame for all frames
			bool audio_muted = false;
			bool audible = false;

			template<class F>
			static void each_frame(impl* m, const F& f)
			{
				f(m);
				for(auto* c : m->child_frames)
					each_frame(c, f);
			}

			// Ports sent to cross-origin frames go through bridges: a port object would be a way into its realm.
			std::unordered_map<uint32_t, std::pair<impl*, impl*>> port_bridges;
			uint32_t next_bridge = 1;
			void bridge_ports(impl* dst, const context& sc, const value& ports, value& dst_ports, value& ids);
			bool frame_running(impl* f);
			void post_hook_task(impl* dst, std::vector<value> args);
			void update_audible();

			struct wheel_block
			{
					std::weak_ptr<element> el;
					int count = 0;
			};

			std::map<const element*, wheel_block> wheel_blocking;
			int wheel_whole = 0;
			int wheel_any = 0;

			// Clones share the device, not the enabled state; disabled tracks yield black frames and silence.
			class track_source : public html::capture_source
			{
					std::shared_ptr<html::capture_source> m_src;
					std::shared_ptr<std::atomic<bool>> m_on = std::make_shared<std::atomic<bool>>(true);
					mutable std::mutex m_lock;
					mutable std::shared_ptr<const std::vector<uint8_t>> m_black;

					class reader : public html::audio_capture_reader
					{
							std::shared_ptr<html::audio_capture_reader> m_r;
							std::shared_ptr<std::atomic<bool>> m_on;

						public:
							reader(std::shared_ptr<html::audio_capture_reader> r, std::shared_ptr<std::atomic<bool>> on)
								: m_r(std::move(r)), m_on(std::move(on))
							{
							}

							int sample_rate() const override { return m_r->sample_rate(); }

							int channels() const override { return m_r->channels(); }

							size_t available() const override { return m_r->available(); }

							int read(float* out, int frames) override
							{
								int n = m_r->read(out, frames);
								if(n > 0 && !m_on->load()) std::fill(out, out + size_t(n) * size_t(std::max(1, channels())), 0.0f);
								return n;
							}
					};

				public:
					explicit track_source(std::shared_ptr<html::capture_source> src) : m_src(std::move(src)) {}

					const std::shared_ptr<html::capture_source>& device() const { return m_src; }

					void enable(bool on) { m_on->store(on); }

					int kind() const override { return m_src->kind(); }

					html::capture_settings settings() const override { return m_src->settings(); }

					html::capture_capabilities capabilities() const override { return m_src->capabilities(); }

					bool ended() const override { return m_src->ended(); }

					float level() const override { return m_on->load() ? m_src->level() : 0.0f; }

					std::shared_ptr<html::audio_capture_reader> audio_reader() override
					{
						auto r = m_src->audio_reader();
						return r ? std::make_shared<reader>(r, m_on) : nullptr;
					}

					html::capture_frame frame() const override
					{
						auto f = m_src->frame();
						if(m_on->load() || !f.pixels) return f;

						std::lock_guard<std::mutex> guard(m_lock);
						size_t size = size_t(f.width) * size_t(f.height) * 4;

						if(!m_black || m_black->size() != size)
						{
							auto b = std::make_shared<std::vector<uint8_t>>(size, uint8_t(0));
							for(size_t i = 3; i < size; i += 4)
								(*b)[i] = 255;
							m_black = b;
						}

						f.pixels = m_black;
						return f;
					}
			};

			// A track the page feeds: canvas.captureStream() pushes the canvas's pixels, a
			// MediaStreamAudioDestinationNode the sound of its graph.
			class fed_source : public html::capture_source
			{
					int m_kind;
					std::string m_label;
					double m_rate = 0;
					mutable std::mutex m_lock;
					html::capture_frame m_frame;
					std::shared_ptr<webaudio::stream_sink> m_sink;
					double m_sample_rate = 0;

					class reader : public html::audio_capture_reader
					{
							std::shared_ptr<webaudio::stream_sink> m_sink;
							int m_rate;

						public:
							reader(std::shared_ptr<webaudio::stream_sink> sink, int rate) : m_sink(std::move(sink)), m_rate(rate) {}

							int sample_rate() const override { return m_rate; }

							int channels() const override { return 2; }

							size_t available() const override
							{
								std::lock_guard<std::mutex> guard(m_sink->lock);
								return m_sink->samples.size() / 2;
							}

							int read(float* out, int frames) override
							{
								std::lock_guard<std::mutex> guard(m_sink->lock);
								size_t n = std::min(size_t(std::max(frames, 0)), m_sink->samples.size() / 2);
								std::copy_n(m_sink->samples.begin(), n * 2, out);
								m_sink->samples.erase(m_sink->samples.begin(), m_sink->samples.begin() + ptrdiff_t(n * 2));
								return int(n);
							}
					};

				public:
					// video: frame_rate 0 means frames come as the canvas changes
					fed_source(std::string label, double frame_rate)
						: m_kind(html::capture_video), m_label(std::move(label)), m_rate(frame_rate)
					{
					}

					fed_source(std::string label, std::shared_ptr<webaudio::stream_sink> sink, double sample_rate)
						: m_kind(html::capture_audio), m_label(std::move(label)), m_sink(std::move(sink)), m_sample_rate(sample_rate)
					{
					}

					int kind() const override { return m_kind; }

					bool ended() const override { return false; }

					html::capture_settings settings() const override
					{
						html::capture_settings st;
						st.label = m_label;
						if(m_kind == html::capture_audio)
						{
							st.sample_rate = int(m_sample_rate);
							st.channels = 2;
							return st;
						}

						std::lock_guard<std::mutex> guard(m_lock);
						st.width = m_frame.width;
						st.height = m_frame.height;
						st.frame_rate = m_rate;
						return st;
					}

					html::capture_frame frame() const override
					{
						std::lock_guard<std::mutex> guard(m_lock);
						return m_frame;
					}

					std::shared_ptr<html::audio_capture_reader> audio_reader() override
					{
						return m_sink ? std::make_shared<reader>(m_sink, int(m_sample_rate)) : nullptr;
					}

					void push(int width, int height, std::vector<uint8_t>&& pixels)
					{
						auto px = std::make_shared<const std::vector<uint8_t>>(std::move(pixels));
						std::lock_guard<std::mutex> guard(m_lock);
						m_frame = {width, height, std::move(px), m_frame.seq + 1};
					}
			};

			struct capture_track
			{
					std::shared_ptr<html::capture_source> src;
					int kind = 0;
					// not a device: a peer connection's incoming track, or one the page feeds (canvas, Web Audio)
					bool remote = false;
					std::shared_ptr<fed_source> fed;
			};

			std::map<int, capture_track> tracks;
			// token = index + 1
			std::vector<std::string> granted_files;

			struct speech_link : html::speech_client
			{
					std::shared_ptr<net_inbox> inbox;

					void speech_event(int id, const char* type, int char_index, int char_length) override
					{
						net_event e;
						e.kind = net_event::k_speech;
						e.op = id;
						e.data = type;
						e.code = char_index;
						e.number = char_length;
						inbox->push(std::move(e));
					}
			};

			std::shared_ptr<html::speech_synth> speech;
			html::speech_synth* speech_of();
			std::set<uint_ptr> detached_canvases;
			std::set<int> broadcast_ids;
			mutable std::vector<std::shared_ptr<worker_link>> ending_workers; // terminated, their threads still at work

			std::set<uint64_t> locks;         // lock_store tickets, held or waiting
			std::set<uint64_t> waiting_locks; // those not answered yet: a page that waits for one is not idle

			void release_locks()
			{
				for(uint64_t ticket : locks)
					lock_store::release(ticket);
				locks.clear();
				waiting_locks.clear();
			}

			struct z_codec
			{
					z_stream zs = {};
					bool inflating = false;
					bool ended = false; // end of the compressed data was read

					~z_codec()
					{
						if(inflating)
							inflateEnd(&zs);
						else
							deflateEnd(&zs);
					}
			};

			std::map<int, std::unique_ptr<z_codec>> zcodecs;
			int znext = 0;

			struct recorder_link : html::recorder_client
			{
					std::shared_ptr<net_inbox> inbox;
					int id = 0;

					void recorder_data(std::string&& bytes) override
					{
						net_event e;
						e.kind = net_event::k_recorder;
						e.op = id;
						e.code = 1;
						e.data = std::move(bytes);
						inbox->push(std::move(e));
					}

					void recorder_end(const std::string& error) override
					{
						net_event e;
						e.kind = net_event::k_recorder;
						e.op = id;
						e.code = 2;
						e.data = error;
						inbox->push(std::move(e));
					}
			};

			std::map<int, std::shared_ptr<html::media_recorder>> recorders;
			int next_recorder = 1;
			void recorder_event(net_event& e);

			// WebCodecs: frames are ids in frame_store, codecs run in codec_runner
			std::map<int, std::shared_ptr<codec_runner>> codecs;
			int next_codec = 1;
			void codec_event(net_event& e);
			bool codecs_busy() const;
			void close_codecs();

			struct canvas_link_target
			{
					std::weak_ptr<element> el;
					// size of the canvas behind the element
					int width = 0;
					int height = 0;
			};

			std::map<uint64_t, canvas_link_target> canvas_links;
			void drop_canvas_links();
			void canvas_commit_event(net_event& e);
			static value n_canvas_link(const args& in);
			static value n_canvas_handle(const args& in);
			static std::shared_ptr<net_inbox> canvas_link_inbox(uint64_t link);
			bool push_canvas_commit(uint64_t link, uint_ptr canvas, int w, int h, const std::vector<unsigned char>* pixels);
			static value n_canvas_commit(const args& in);

			static uint64_t frame_arg(const args& in, int index);

			static value frame_value(const context& c, uint64_t id) { return c.num(double(id)); }

			static value n_vf_from_canvas(const args& in);

			static value n_vf_from_bytes(const args& in);

			static value n_vf_from_track(const args& in);

			static value n_vf_clone(const args& in) { return frame_value(in.cx, frame_store::get().clone(frame_arg(in, 0))); }

			static value n_vf_crop(const args& in);
			static value n_vf_close(const args& in);
			static value n_vf_info(const args& in);

			static value n_vf_read(const args& in);

			static value n_vf_canvas(const args& in);

			static html::video_codec_config codec_config(const args& in, int at);
			static value n_vc_supported(const args& in);
			static value n_vc_create(const args& in);
			static std::shared_ptr<codec_runner> runner_arg(const args& in);
			static value n_vc_encode(const args& in);
			static value n_vc_decode(const args& in);
			static value n_vc_flush(const args& in);
			static value n_vc_close(const args& in);
			int next_track = 1;
			// as last reported to the host
			bool capture_camera = false;
			bool capture_mic = false;
			bool capture_screen = false;
			void capture_report();
			void capture_event(net_event& e);

			// WebRTC: peers live in the WebRTC engine; their events come back through the inbox
			struct rtc_link : html::rtc_observer
			{
					std::shared_ptr<net_inbox> inbox;
					int peer = 0;

					void rtc_notify(html::rtc_event&& ev) override
					{
						net_event e;
						e.kind = net_event::k_rtc;
						e.op = peer;
						e.code = ev.op;
						e.sb = ev.channel;
						e.number = ev.number;
						e.flag = ev.binary;

						if(ev.type == "frame")
						{
							e.data = std::move(ev.data);
							e.json = std::move(ev.json);
						}
						else
							e.data = ev.type == "dcmessage" ? std::move(ev.data) : std::move(ev.json);

						e.text = std::move(ev.type);
						inbox->push(std::move(e));
					}
			};

			std::map<int, std::shared_ptr<html::rtc_peer>> rtc_peers;
			// peers whose page may not see the addresses of this machine, with their getStats operations in flight
			std::map<int, std::set<int>> rtc_masked;
			int next_rtc = 1;
			std::chrono::steady_clock::time_point rtc_activity;
			html::rtc_peer* rtc_peer_of(const args& in);
			void rtc_event(net_event& e);
			void close_peers();

			std::map<int, media_rec> media;
			int next_media = 1;
			int next_loader = 1;
			std::vector<std::weak_ptr<element>> media_removed; // paused at the end of the task unless reinserted
			std::chrono::steady_clock::time_point media_activity;

			bool media_busy();

			media_rec* media_of(int id);
			std::shared_ptr<media_player> player_of(int id);
			void media_live(media_rec& r, double ms);
			bool media_animating();
			void poll_media();
			void media_unlinked(const element::ptr& el);
			void pause_removed_media();
			void media_event(const net_event& e);
			void audio_event(const net_event& e);

			void media_loader_event(const net_event& e);

			void report_silent_media(const std::string& url);
			void close_media();

			void close_network();

			bool dispatch(const value& target, const char* type, const value& init);
			double user_active = -1e9;  // now() of the user's last click, key or touch
			bool ctrl_key_down = false; // a Ctrl+key of the user is being handled

			double next_timer_due() const;
			// of this and the frames in it
			double next_tree_timer_due() const;

			static double media_idle_ms();
			double media_idle_due = -1;

			void media_idle(media_rec& r);

			// A silent video playing in a hidden tab releases its decoder after this long (media_player::suspend_playing),
			// like Chrome pausing muted hidden videos: two background hero videos held 300-700 MB of GPU memory.
			static double media_hidden_ms() { return 2000; }

			void media_hidden(media_rec& r);

			void suspend_idle_media();

			void free_timer(timer_entry& t);

			bool interrupt_check(bool every_call);

			fetch_response fetch_blocking(const fetch_request& req);

			void promise_rejected(const value& promise, const value& reason, bool handled);

			void report_rejections();

			static std::string resolve_url(const std::string& base, const std::string& name);

			std::string module_resolve(const char* base, const char* name) const;

			bool module_source(const context& c, const std::string& module_url, std::string& source);

			void eval_script(const std::string& code, const std::string& filename, bool module, int line = 0, int column = 0);

			static element::ptr arg_node(const context& ctx, const value& v);
			static const element::ptr& arg_node_ref(const context& ctx, const value& v);
			static const element::ptr& no_node();

// the first argument is the node a DOM method was called on: a wrong one is Chrome's "Illegal invocation"
#define NODE_ARG(var, index)                                                                                                               \
	const element::ptr& var = in.argc > (index) ? arg_node_ref(in.cx, in[index]) : no_node();                                              \
	if(!var) return in.cx.throw_type_error((index) == 0 ? "Illegal invocation" : "a Node is expected")
// a copy: for natives that repoint the argument's wrapper to another element (text pieces)
#define NODE_ARG_COPY(var, index)                                                                                                          \
	element::ptr var = in.argc > (index) ? arg_node(in.cx, in[index]) : nullptr;                                                           \
	if(!var) return in.cx.throw_type_error((index) == 0 ? "Illegal invocation" : "a Node is expected")

			static value n_root(const args& in);

			static value n_set_protos(const args& in);

			static value n_is_node(const args& in);

			// Node.nodeType
			enum
			{
				node_element = 1,
				node_text = 3,
				node_comment = 8,
				node_fragment = 11
			};

			static int node_type(const element* el);

			static value n_node_type(const args& in);

			static value n_node_type_of(const args& in);
			static value n_data_kinds(const args& in);
			static value n_tree_watch(const args& in);

			static value n_tag_name(const args& in);

			static value wrap_fast(const args& in, element* e);

			static value n_parent(const args& in);

			static value nodes_array(impl* m, const std::vector<element::ptr>& nodes);

			static value n_child_nodes(const args& in);

			static child_list::const_iterator run_start(const child_list& children, child_list::const_iterator it);

			static value n_sibling(const args& in);

			static element* sibling_of(impl* /*m*/, const element::ptr& el, int32_t dir, bool elements);

			static value n_section_child(const args& in);

			static value n_edge_child(const args& in);

			static element* edge_child_of(element* el, bool last);

			static void fast_fallback(const v8::FunctionCallbackInfo<v8::Value>& info);

			// The return value goes straight into the call's slot: a wrapper from its traced reference, a number or a
			// boolean as itself, a string from the attribute string cache. The current context (a handle) and the args
			// the other natives get are made only by a body that needs them (to wrap a new node, find this page's state,
			// read an argument). Each of these was a few ns of a getter that costs Chrome 4-6.
			struct fast_call
			{
					const v8::FunctionCallbackInfo<v8::Value>& info;
					v8::Isolate* iso;
					mutable v8::Local<v8::Context> ctx_;

					context cx() const
					{
						if(ctx_.IsEmpty()) ctx_ = iso->GetCurrentContext();
						return context(iso, ctx_);
					}

					args in() const { return args{cx(), info.Length(), &info}; }

					impl* m() const { return self(cx()); }

					void ret(element* e) const
					{
						if(!e) return info.GetReturnValue().SetNull();
						if(auto* nd = static_cast<node_data*>(e->script_data()))
							return info.GetReturnValue().Set(static_cast<jsb::wrapper_shim*>(nd->shim)->self);

						value w = m()->wrap(e->shared_from_this());
						if(!w.is_exception() && !w.local().IsEmpty()) info.GetReturnValue().Set(w.local());
					}

					// an attribute's text, "" for none (id, className); null for none (getAttribute)
					void ret_text(const char* v, bool null_for_none) const
					{
						if(!v) return null_for_none ? info.GetReturnValue().SetNull() : info.GetReturnValue().SetEmptyString();
						if(!*v) return info.GetReturnValue().SetEmptyString();

						m()->attr_strings.put(iso, v, info.GetReturnValue());
					}
			};

			using fast_body = bool (*)(const fast_call& c, node_data* nd);

			static bool light_plain(const element* el, const element* p);
			static element* shown_parent(const element* el);

			template<list_kind Kind>
			static bool fast_list(const fast_call& c, node_data* nd);

			static bool fast_node_type(const fast_call& c, node_data* nd);
			static bool fast_is_connected(const fast_call& c, node_data* nd);
			static bool fast_parent_node(const fast_call& c, node_data* nd);
			static bool fast_parent_element(const fast_call& c, node_data* nd);

			template<int Dir, bool Elements>
			static bool fast_sibling(const fast_call& c, node_data* nd)
			{
				if(!light_plain(nd->el.get(), shown_parent(nd->el.get()))) return false;

				c.ret(sibling_of(c.m(), nd->el, Dir, Elements));
				return true;
			}

			// a host's or a slot's children script sees aren't its engine children
			template<bool Last>
			static bool fast_edge_child(const fast_call& c, node_data* nd)
			{
				element* el = nd->el.get();
				if(el->shadow_scope() != 0 || el->tag() == _slot_) return false;

				c.ret(edge_child_of(el, Last));
				return true;
			}

			template<bool Last>
			static bool fast_edge_element(const fast_call& c, node_data* nd)
			{
				element* el = nd->el.get();
				if(el->shadow_scope() != 0 || el->tag() == _slot_) return false;

				element* e = edge_child_of(el, Last);
				if(e && node_type(e) != node_element) e = sibling_of(c.m(), e->shared_from_this(), Last ? -1 : 1, true);

				c.ret(e);
				return true;
			}

			static const char* attr_of(const element* el, std::string_view name);

			// getAttribute()'s look-up: any namespace. False: the JavaScript version must look, by the name as it was given.
			static bool find_attribute(const fast_call& c, const element* el, const char*& text);

			// id and className: an element's attribute or ""
			template<bool ClassName>
			static bool fast_attr_text(const fast_call& c, node_data* nd)
			{
				const element* el = nd->el.get();
				if(node_type(el) != node_element) return false;

				c.ret_text(attr_of(el, ClassName ? std::string_view("class") : std::string_view("id")), false);
				return true;
			}

			static bool attr_name_arg(const fast_call& c, char (&buf)[64], bool& lowered);
			static bool fast_get_attribute(const fast_call& c, node_data* nd);
			static bool fast_has_attribute(const fast_call& c, node_data* nd);

			static bool fast_create_element(const fast_call& c, node_data*);

			static node_data* node_arg(const fast_call& c, int i);
			static bool text_arg(const fast_call& c, std::string& text);

			// no observer, live range, node iterator or open popover: a change of the tree or a text is the engine's alone
			bool tree_quiet() const
			{
				return !(tree_watch & (watch_observers | watch_ranges | watch_popovers | watch_iterators)) && !data_kinds;
			}

			static bool custom_candidate(const element* el);
			// styles: gets the <style> elements that will have a load event; without it one is no plain element
			static bool plain_subtree(const element* el, bool scripts, bool custom, int& budget, std::vector<element*>* styles = nullptr);
			// plain_subtree() for a node on its way into the document, under parent; custom: custom elements may be in it
			bool plain_insert(const element* parent, const element* node, std::vector<element*>& styles, bool custom = false) const;
			// a node without a parent, or one that dom.js has nothing to do for when it leaves its parent
			bool plain_move(const element::ptr& node);
			// Inserts a node where dom.js has nothing to add (but the reactions of custom elements, with custom). False:
			// nothing was done.
			bool insert_plain(const context& cx, const element::ptr& parent, const element::ptr& node, const element::ptr& ref,
			                  const value& wrapper, bool custom, value& result);
			static std::vector<element::ptr> custom_candidates(const element::ptr& el);
			static value n_insert_custom(const args& in);

			// <style> elements that came to the document, until the task that fires their load events
			std::vector<std::weak_ptr<element>> style_loads;
			void queue_style_loads(const std::vector<element*>& styles);
			static value n_take_style_loads(const args& in);
			bool custom_inside(const element::ptr& el) const;
			bool focus_inside(const element* el);

			template<bool WithRef>
			static bool fast_insert(const fast_call& c, node_data* nd);
			static bool fast_append(const fast_call& c, node_data* nd);
			static bool fast_replace_children(const fast_call& c, node_data* nd);
			// The arguments, all of them nodes, at the end of nd's element or (replace) in place of its children. False: nothing
			// was done.
			static bool put_nodes(const fast_call& c, node_data* nd, bool replace);
			// a node of put_nodes() goes from where it is to the end of the fragment to; wrapper is the node's
			void take_node(const context& cx, const element::ptr& to, const element::ptr& node, const value& wrapper);
			void remove_children(const element::ptr& parent);
			void write_markup(const element::ptr& parent, const std::string& html);

			// Elements whose innerHTML was written, while no script could have looked at them since; of root_frame
			struct late_markup
			{
					impl* home;
					element::ptr parent;
					v8::Global<v8::String> html; // it waits, and the element is empty; none: the element has its content
			};

			std::vector<late_markup> late_writes;
			// false: the caller writes it now
			bool put_off_markup(const context& cx, const element::ptr& parent, const value& html);
			static void land_markup(void* root);
			static bool fast_query_selector(const fast_call& c, node_data* nd);

			template<bool Self>
			static bool fast_remove(const fast_call& c, node_data* nd);

			static bool fast_set_text_content(const fast_call& c, node_data* nd);
			static bool fast_set_data(const fast_call& c, node_data* nd);

			static bool fast_remove_attribute(const fast_call& c, node_data* nd);
			static bool fast_set_attribute(const fast_call& c, node_data* nd);

			// the observedAttributes of each custom element, by its name
			std::unordered_map<string_id, std::vector<std::string>> custom_observed;
			static value n_custom_observed(const args& in);
			static bool shadow_only(const element* host);
			static bool fast_checked(const fast_call& c, node_data* nd);
			static bool fast_set_checked(const fast_call& c, node_data* nd);
			static value n_change_class(const args& in);

			// Quiet: as jsb::native_trampoline's
			template<fast_body F, bool Quiet = false>
			static void fast_member(const v8::FunctionCallbackInfo<v8::Value>& info)
			{
				if constexpr(!Quiet) jsb::finish_late();

				v8::Local<v8::Value> recv = info.This();
				if(recv->IsObject())
				{
					v8::Isolate* iso = info.GetIsolate();
					auto* data = jsb::wrapper_class::unwrap_node(iso, recv.As<v8::Object>());
					if(data && F(fast_call{info, iso, {}}, static_cast<node_data*>(data))) return;
				}
				fast_fallback(info);
			}

			// a member whose receiver doesn't matter (document.createElement() makes an element of this window's document
			// whatever it is called on, as the JavaScript version does)
			template<fast_body F>
			static void fast_any(const v8::FunctionCallbackInfo<v8::Value>& info)
			{
				jsb::finish_late();
				if(F(fast_call{info, info.GetIsolate(), {}}, nullptr)) return;
				fast_fallback(info);
			}

			// The native members of the interfaces: the one list 30-fast.js installs from. What a native leaves alone is
			// answered by the JavaScript member it replaces.
			enum member_kind
			{
				getter,
				setter,
				method
			};

			enum member_flags
			{
				plain = 0,
				any_receiver = 1,  // it ignores the receiver
				every_subclass = 2 // it answers for the subclasses with their own version too
			};

			struct native_member
			{
					const char* iface;
					const char* name;
					member_kind kind;
					v8::FunctionCallback callback;
					member_flags flags = plain;
			};

			static const native_member* native_members(size_t& count);
			static value n_native_members(const args& in);
			static value n_html_tags(const args& in);

			static bool surely_html(const element* el);
			static bool plain_tree(const element* el);
			static void ret_string(const fast_call& c, const std::string& text);
			static bool fast_owner_document(const fast_call& c, node_data* nd);
			static bool fast_data(const fast_call& c, node_data* nd);
			static bool fast_node_value(const fast_call& c, node_data* nd);
			static bool fast_text_content(const fast_call& c, node_data* nd);
			static bool fast_has_child_nodes(const fast_call& c, node_data* nd);
			static bool fast_contains(const fast_call& c, node_data* nd);

			// nodeName, tagName (HTML's in capitals) and localName
			template<bool Capitals, bool AnyNode>
			static bool fast_name(const fast_call& c, node_data* nd)
			{
				const element* el = nd->el.get();
				const int type = node_type(el);
				impl* m = c.m();

				if(type != node_element)
				{
					if(!AnyNode || m->data_kinds) return false;
					c.ret_text(type == node_text ? "#text" : type == node_comment ? "#comment" : "#document-fragment", false);
					return true;
				}

				if((m->tree_watch & watch_names) || !surely_html(el)) return false;

				const char* tag = el->get_tagName();
				if(!Capitals)
				{
					c.ret_text(tag, false);
					return true;
				}

				char buf[64];
				size_t n = 0;
				for(; tag[n]; n++)
				{
					if(n + 1 >= sizeof(buf) || (uint8_t) tag[n] >= 0x80) return false;
					buf[n] = (char) (tag[n] >= 'a' && tag[n] <= 'z' ? tag[n] - 32 : tag[n]);
				}
				buf[n] = 0;

				c.ret_text(buf, false);
				return true;
			}

			static value n_fast_member(const args& in);

			static value n_data(const args& in);

			static bool name_in(const char* name, std::initializer_list<std::string_view> names);
			static void escape_html(const std::string& s, std::string& out, bool attr);
			static bool serialize_children(const element::ptr& el, std::string& out);
			static bool serialize_element(const element::ptr& c, std::string& out);

			static value n_inner_html(const args& in);

			static void collect_text(const element::ptr& el, std::string& out);

			static value n_text(const args& in);

			static value n_set_data(const args& in);

			void set_data_now(node_data* nd, const std::string& text);

			void remove_all_children(const element::ptr& el);

			static value n_set_text(const args& in);

			void set_text_now(node_data* nd, const std::string& text);
			template<class Texts>
			void style_new_texts(const element::ptr& el, const Texts& texts);

			static value n_attr_count(const args& in);

			static value n_attrs(const args& in);

			static value n_get_attr(const args& in);

			static value n_set_attr(const args& in);

			static value n_set_attribute(const args& in);

			static value attr_text(const args& in, const string_map::value_type* attr, bool want_key);

			static value n_qualified_attr(const args& in);

			static value n_attr_ns(const args& in);

			static value n_has_namespaced_attrs(const args& in);

			static value n_rename_attr(const args& in);

			static void set_attr_now(const context& cx, const element::ptr& el, const std::string& name, const std::string& text);

			// Node.cloneNode() in one native call instead of one per node and attribute. Scripts and templates keep JS
			// state, so subtrees with them go to the JS version (null here): found while copying, not by a walk first.
			struct clone_state
			{
					std::vector<element::ptr> wraps;                           // Text nodes to wrap once the copy is whole
					std::vector<element::ptr> images;                          // detached images to load, once it is whole
					std::vector<std::pair<element::ptr, element::ptr>> fields; // (source, copy) of inputs and textareas
					bool unsupported = false;
			};

			static bool clone_unsupported(const element::ptr& el);

			element::ptr clone_element(const element::ptr& src, bool deep, clone_state& st);

			static value n_clone_tree(const args& in);

			static value n_remove_attr(const args& in);

			void remove_attr_now(const context& cx, const element::ptr& el, const std::string& name);

			static void frame_attr_changed(const context& ctx, const element::ptr& el, const std::string& name);

			static value n_create_element(const args& in);

			static value n_create_text(const args& in);

			static value n_create_comment(const args& in);

			static value n_parse_html(const args& in);

			static value n_insert_before(const args& in);
			value insert_node(const context& cx, const element::ptr& parent, const element::ptr& node, const element::ptr& ref,
			                  const value& node_value, bool slot_move);

			static value n_set_inner_html(const args& in);

			static value n_remove_children(const args& in);

			static value n_remove_child(const args& in);

			void remove_node(const element::ptr& parent, const element::ptr& node);

			static value n_connected(const args& in);

			element::ptr query(const element::ptr& el, const query_text& q, int32_t scope, std::vector<element::ptr>* all);

			static value n_query_all(const args& in);

			static value n_custom_candidates(const args& in);

			static value n_matches(const args& in);

			static value n_closest(const args& in);

			static value n_attr_changed(const args& in);

			static int attr_changed_now(const context& cx, const element::ptr& el, const std::string& name, const std::string& old_value,
			                            const std::string& new_value);

			static value n_set_pseudo_class(const args& in);

			// the object the page's document is: it finds forms and images by name itself
			static value n_named_object(const args& in)
			{
				return jsb::runtime::named_object(in.cx);
			}

			// ::backdrop is a hidden box inserted just before the dialog
			static value n_set_backdrop(const args& in);

			static value n_top_layer(const args& in);

			static value n_style_changed(const args& in);

			static value n_set_style_attr(const args& in);

			static void style_changed_now(impl* m, const element::ptr& el, bool layout, bool layer_only, bool at_once);

			static value n_add_stylesheet(const args& in);

			static value n_sheets_like(const args& in);

			// (scope, first, count): sheetsLike for all the sheets of another tree, whose ids follow each other
			static value n_adopt_again(const args& in);

			static value n_new_stylesheet(const args& in)
			{
				return in.cx.int32(self(in.cx)->doc->new_sheet_id());
			}

			static value n_character_set(const args& in)
			{
				const auto& doc = self(in.cx)->doc;
				return in.cx.str(html::encoding_title(doc ? doc->source_encoding() : html::encoding::utf_8));
			}

			// (text): the mode of a document that starts with it; without one, of this document
			static value n_compat_mode(const args& in)
			{
				const auto& doc = self(in.cx)->doc;
				if(!doc) return in.cx.str("CSS1Compat");

				const auto mode = in.argc > 0 ? document::parse(in.cx.to_string(in[0]), doc->container())->mode() : doc->mode();
				return in.cx.str(mode == quirks_mode ? "BackCompat" : "CSS1Compat");
			}

			// (text): the doctype of a document that starts with it; without one, of this document. [name, publicId,
			// systemId], or null
			static value n_doctype(const args& in);

			// (text): what document.open() and write() start the page with, up to its doctype
			static value n_start_again(const args& in)
			{
				const auto& doc = self(in.cx)->doc;
				if(doc && in.argc > 0) doc->start_again(*document::parse(in.cx.to_string(in[0]), doc->container()));
				return value();
			}

			static value n_remove_stylesheet(const args& in);
			static value n_style_sheet_id(const args& in);

			bool sheet_readable(html::el_link* link);
			static value n_sheet_text(const args& in);
			static value n_sheet_replace(const args& in);

			static value n_custom_props(const args& in);

			static value n_css_animations(const args& in);

			static value n_css_animation_control(const args& in);

			static value n_css_transition_ends(const args& in);

			static value n_wa_set(const args& in);

			static value n_wa_progress(const args& in);

			static value n_wa_drop(const args& in);

			static value n_popover_invoker(const args& in);

			static value n_test_input(const args& in);

			static value n_wa_ease(const args& in);

			static value n_shadow_host(const args& in);
			// (scope): the host of that shadow tree, null when it is gone
			static value n_tree_host(const args& in);

			static void activate_styles(const element::ptr& el);
			static void reactivate_styles(const element::ptr& el);

			static value n_sheet_pending(const args& in);
			static value n_restart_preload(const args& in);
			static value n_activate_styles(const args& in);

			static value n_tree_scope(const args& in);
			static value n_slotted_in(const args& in);

			static value n_shadow_mark(const args& in);

			static value n_shadow_append(const args& in);

			int stat_layouts = 0;
			int stat_restyles = 0;
			int stat_rebuilds = 0;
			int stat_attrs = 0;
			int stat_inserts = 0;
			int stat_queries = 0;

			// n_scroll_info's content size per layout pass
			struct content_size_entry
			{
					std::weak_ptr<element> el;
					unsigned pass = 0;
					html::size size;
			};

			std::unordered_map<const element*, content_size_entry> content_sizes;

			void ensure_style(const element::ptr& el);

			void flush_script_animations();

			// read: for a script that reads the layout, not only a style
			// boxes_only: see flush_svgs()
			void ensure_layout(bool read = true, bool boxes_only = false);
			// the box of el is read: it and what it is in were styled (document::note_layout_read)
			static void note_box_read(const element::ptr& el);

			static std::shared_ptr<render_item> render_of(impl* m, const element::ptr& el);

			static bool transform_of(const element::ptr& el, transform_matrix& out);
			static void transform_rect(const transform_matrix& m, double r[4]);

			static value n_image_size(const args& in);

			static value n_image_current(const args& in);

			static value n_svg_shape(const args& in);

			static void element_rect(impl* m, const element::ptr& el, bool transformed, double r[4]);

			static value n_rect(const args& in);

			static void overflow_clips(const element::ptr& el, bool& x, bool& y);

			static value n_io_geometry(const args& in);

			static std::vector<position> inline_fragments(const element::ptr& el);

			static value n_calc_size_text(const args& in);

			static value n_pseudo_node(const args& in);

			static value n_has_box(const args& in);

			static value n_client_rects(const args& in);

			static value n_box_sizes(const args& in);

			static value n_scroll_info(const args& in);

			static value n_scroll_shift(const args& in);

			static el_control* control_of(const element::ptr& el);

			static value n_control_commit(const args& in);

			static el_canvas* canvas_of(const element::ptr& el);

			static value n_canvas_create(const args& in);

			static value n_canvas_op(const args& in);

			// the <canvas> elements by the canvas they show
			std::unordered_map<uint_ptr, std::weak_ptr<element>> canvas_elements;
			void canvas_drawn(uint_ptr id);

			// calls that wait in the buffer of dom/03-canvas.js
			global canvas_batch;
			global canvas_texts;
			bool run_canvas_op(uint_ptr id, canvas_call& call);
			void run_canvas_batch();
			void flush_canvas_ops();
			static value n_canvas_flush(const args& in);

			// C++ exceptions must not unwind through V8's frames
			template<jsb::native_fn F>
			static value guarded(const args& in)
			{
				try
				{
					return F(in);
				}
				catch(const std::bad_alloc&)
				{
					return in.cx.throw_range_error("out of memory");
				}
				catch(const std::length_error&)
				{
					return in.cx.throw_range_error("out of memory");
				}
			}

			static value n_canvas_encode(const args& in);

			static value n_canvas_detached(const args& in);
			static value n_canvas_decode(const args& in);
			static value n_canvas_free(const args& in);

			static value n_canvas_image_clean(const args& in);

			static value n_canvas_tainted(const args& in);

			static value n_canvas_taint(const args& in);

			static value n_canvas_place(const args& in);

			static value n_canvas_read(const args& in);

			static value n_canvas_write(const args& in);

			static int media_id(const args& in, int index = 0);
			static int32_t int_arg(const args& in, int index, int32_t def = 0);
			static double num_arg(const args& in, int index, double def = 0);

			struct webgl_rec
			{
					std::unique_ptr<webgl::context> ctx;
					std::weak_ptr<element> el;
					uint_ptr bitmap = 0;    // canvas bitmap in the container
					bool offscreen = false; // an OffscreenCanvas's: no element, the bitmap is its own
					uint64_t link = 0;      // a transferred OffscreenCanvas's: frames go to that element
					uint32_t draw_fb = 0;   // framebuffer draws go to; 0 is the drawing buffer
					std::map<int, void*> syncs;
					int next_sync = 1;
					double last_read = -1e9; // time of the last readback, virtual in yhrender
			};

			std::map<int, webgl_rec> webgl;
			int next_webgl = 1;

			// a context made current; between calls GL goes to another thread that waits for it
			struct gl_use
			{
					webgl_rec* rec = nullptr;
					gl_use() = default;

					explicit gl_use(webgl_rec* r) : rec(r) {}

					gl_use(const gl_use&) = delete;

					gl_use(gl_use&& o) noexcept : rec(o.rec) { o.rec = nullptr; }

					~gl_use()
					{
						if(rec) webgl::yield();
					}

					webgl_rec* operator->() const { return rec; }

					explicit operator bool() const { return rec != nullptr; }
			};

			static gl_use webgl_of(impl* m, const args& in);

			static void* const* gl_fns()
			{
				return webgl::functions();
			}

			// a function index that came from script: nullptr outside the table
			static void* gl_fn_checked(int fn)
			{
				return fn >= 0 && fn < webgl::function_count() ? webgl::functions()[fn] : nullptr;
			}

			void flush_webgl();

			void renew_webgl();

			static value n_gl_create(const args& in);

			static value n_gl_resize(const args& in);

			static value n_gl(const args& in);

			static value n_gl_error(const args& in);
			static value n_gl_synth(const args& in);

			static value n_gl_ext(const args& in);
			static value n_gl_exts(const args& in);

			static value n_gl_bind_fb(const args& in);

			static value n_gl_obj(const args& in);

			static value n_gl_shader_source(const args& in);

			static value n_gl_log(const args& in);

			static value n_gl_loc(const args& in);
			static value n_gl_bind_attrib(const args& in);

			static value n_gl_active(const args& in);

			static value n_gl_get(const args& in);
			static value n_gl_get_str(const args& in);

			static value n_gl_getv(const args& in);

			static bool bytes_view(const args& in, const value& v, uint8_t*& data, size_t& size);
			static bool bytes_part(const args& in, int index, int64_t offset, int64_t length, uint8_t*& data, size_t& size);

			static value n_gl_buffer_data(const args& in);

			static value n_gl_buffer_sub_data(const args& in);

			static value n_gl_get_buffer_sub_data(const args& in);

			static int gl_pixel_bytes(uint32_t format, uint32_t type);

			static uint16_t half_of(float f);

			static bool gl_convert_dom(const uint8_t* bgra, int w, int h, uint32_t format, uint32_t type, bool premultiply, bool flip,
			                           bool straight, std::vector<uint8_t>& out);

			struct unpack_guard; // js_engine_canvas.cpp

			static value n_gl_tex(const args& in);

			static value n_gl_read_pixels(const args& in);

			static value n_gl_uniformv(const args& in);

			static value n_gl_enums(const args& in);

			static value n_gl_clear_bufferv(const args& in);

			static value n_gl_strings(const args& in);
			static value n_gl_active_uniforms(const args& in);

			static value n_gl_sync(const args& in);

			static value n_gl_precision(const args& in);
			static value n_gl_attached(const args& in);

			static value n_gl_multi_draw(const args& in);

			static value n_gl_flush(const args& in);

			static value n_gl_destroy(const args& in);

			static value time_ranges(const context& cx, const std::vector<media_time_range>& r, value arr, uint32_t& i);

			static value n_fullscreen(const args& in);

			static value n_pip_open(const args& in);
			static value n_pip_close(const args& in);
			static value n_pip_state(const args& in);

			static value n_fullscreen_allowed(const args& in);

			static value n_wheel_listen(const args& in);

			static value n_frame_fullscreen_exit(const args& in);

			int grant_file(const std::string& path);
			value file_infos(const context& c, const std::vector<std::string>& paths, bool expand);

			static value n_choose_files(const args& in);
			static value n_choose_color(const args& in);

			static value n_print(const args& in);

			static value n_drag_begin(const args& in);

			static value n_navigate_form(const args& in);

			static value n_file_read(const args& in);

			static size_t utf16_of(const std::string& s, size_t bytes);
			static size_t bytes_of_utf16(const std::string& s, size_t units);
			static bool script_node(const element::ptr& child, bool& in_run);
			static size_t engine_offset(const element::ptr& el, double offset);
			static double script_offset(const element::ptr& el, size_t offset);

			static value n_sel_get(const args& in);

			static value n_sel_set(const args& in);

			static value n_caret_rect(const args& in);

			static value n_caret_from_point(const args& in);

			static value n_range_rects(const args& in);

			static value n_editing_host(const args& in);

			value clipboard_data(context cx);
			static value n_clipboard_read(const args& in);
			static value n_clipboard_paste(const args& in);

			static value n_clipboard_write(const args& in);

			static value n_design_mode(const args& in);

			static value n_request_permission(const args& in);

			static value n_request_display(const args& in);

			static value n_capture_devices(const args& in);

			static value n_capture_open(const args& in);

			static value n_capture_stop(const args& in);

			static value n_capture_clone(const args& in);

			static value n_bc_open(const args& in);
			static value n_bc_post(const args& in);
			static value n_bc_close(const args& in);

			static value n_lock_acquire(const args& in);
			static value n_lock_release(const args& in);
			static value n_lock_query(const args& in);

			static value n_speech_voices(const args& in);
			static value n_speech_speak(const args& in);
			static value n_speech_control(const args& in);

			static value n_capture_enable(const args& in);

			static value n_capture_info(const args& in);

			static value n_capture_canvas(const args& in);
			static value n_canvas_frame(const args& in);

			static value n_capture_level(const args& in);

			static std::string rtc_str(const args& in, int k);
			static value n_rtc_available(const args& in);
			static value n_rtc_create(const args& in);
			static value n_rtc_call(const args& in);
			static value n_rtc_query(const args& in);
			static value n_rtc_track(const args& in);
			static value n_rtc_receiver(const args& in);
			static value n_rtc_negotiation(const args& in);
			static value n_rtc_channel(const args& in);
			static value n_rtc_send(const args& in);
			static value n_rtc_frame(const args& in);
			static value n_rtc_close_channel(const args& in);
			static value n_rtc_close(const args& in);
			static value n_rtc_caps(const args& in);
			static value n_rtc_cert(const args& in);

			static value n_media_stream(const args& in);

			static value n_recorder_supported(const args& in);

			static value n_recorder_create(const args& in);

			static value n_recorder_call(const args& in);

			static value n_wa_media(const args& in);

			static value n_wa_worklet(const args& in);
			static value n_wa_param(const args& in);
			static value n_wa_outputs(const args& in);

			static value n_wa_stream(const args& in);

			static value n_wa_stream_dest(const args& in);

			static value n_media_create(const args& in);

			static value n_media_load(const args& in);

			static value n_media_attach(const args& in);

			static value n_media_unload(const args& in);

			static value n_media_call(const args& in);

			static value n_media_status(const args& in);

			static value n_media_can_play(const args& in);

			static value n_mse_add(const args& in);

			static value n_mse_call(const args& in);

			static value n_mse_append(const args& in);

			static value n_eme_append(const args& in);

			static value n_eme_keys(const args& in);

			static value n_eme_abort(const args& in);

			static value n_mse_buffered(const args& in);

			static impl::audio_ctx* audio_by_id(impl* m, int32_t id);
			static impl::audio_ctx* audio_of(impl* m, const args& in);
			static bool floats_of(const args& in, int index, std::vector<float>& out);
			static std::string planar(const std::vector<std::vector<float>>& chans);

			static value n_wa_create(const args& in);

			static value n_wa_call(const args& in);

			static value n_wa_decode(const args& in);

			static value n_wa_biquad_response(const args& in);

			static value n_child_generation(const args& in);

			static value n_dom_generation(const args& in);

			static value n_images(const args& in);

			static value n_image_sources(const args& in);

			static value n_base_href(const args& in);

			static value n_by_id(const args& in);

			static value n_select_id(const args& in);

			static value n_has_element_child(const args& in);

			static value n_style_generations(const args& in);

			static value n_img_generation(const args& in);

			static value n_canvas_text_width(const args& in);

			static value n_canvas_query(const args& in);

			static size_t utf16_index(const std::string& s, size_t byte_offset);

			// a field's selection as scripts see it: start, end, 1 for forward
			static std::array<int32_t, 3> field_selection(const el_control& ctl);

			static size_t byte_offset(const std::string& s, size_t utf16);

			static value n_field_value(const args& in);

			static value n_set_field_value(const args& in);
			// the same for an <input> that takes any text as its value; 0 for the others
			static value n_set_text_value(const args& in);

			static value n_field_selection(const args& in);

			static value n_set_field_selection(const args& in);

			static value n_field_history(const args& in);

			static value n_field_insert(const args& in);

			static value n_focus(const args& in);

			static value n_focus_window(const args& in);

			static value n_has_focus(const args& in);

			void script_focus(const element::ptr& el);

			void fix_focus();

			static value n_blur_removed(const args& in);

			static value n_can_focus(const args& in);

			static value n_activate(const args& in);

			static value n_active_element(const args& in);

			static value n_submit_form(const args& in);

			static value n_is_checked(const args& in);
			static value n_set_checked(const args& in);
			static value n_selected_index(const args& in);
			static value n_select_at(const args& in);
			// options whose state the last call changed
			static void changed_options(const context& cx);

			static value n_reset_form(const args& in);

			static value n_selection_text(const args& in);

			static value n_cookies(const args& in);

			static value n_set_cookie(const args& in);

			static value n_scroll_element(const args& in);

			static std::string color_string(const web_color& c);
			static std::string own_control_computed(const element::ptr& el, const std::string& prop);

			static std::string px_string(float v);

			static std::string number_text(double v, const char* unit = "");

			static std::string length_text(css_length l, const html_tag* tag, html::document* doc);

			std::string url_text(const std::string& address, const std::string& base) const;

			static bool url_needs_canonical(const std::string& address);

			// Where a property that isn't inherited gets its value: up the parents while it says inherit. The value is
			// null if there is none but the initial one.
			struct declared_at
			{
					const html_tag* tag = nullptr;
					const property_value* value = nullptr;
			};

			static declared_at find_declared(const element::ptr& el, string_id id);

			// Computed text that starts with this still needs its canonical form, which lh.computedText() (22-computed.js)
			// gives it: the order of a gradient's parts, steps(), path(), ...
			static constexpr char raw_text = '\x01';
			// a property that says initial: not its parent's value though it may be inherited
			static constexpr const char* initial_text = "\x02";

			void computed_tokens(std::string& out, const css_token_vector& tokens, const html_tag* tag, const std::string& base,
			                     bool is_image) const;

			std::string image_text(const image& img, const html_tag* tag, const std::string& base, bool& raw) const;

			bool layered_computed(const element::ptr& el, const std::string& prop, std::string& out) const;

			static std::string timing_computed(const element::ptr& el, const std::string& prop);

			std::string cascaded_computed(const element::ptr& el, const std::string& prop) const;

			std::string decoration_computed(const element::ptr& el, const std::string& prop) const;

			static bool compat2_computed(const css_properties& css, const std::string& prop, std::string& out);

			static std::string compat_computed(const css_properties& css, const std::string& prop);

			static std::string serialize_content(const std::string& src);

			// getComputedStyle's text of one group of properties; false: dom.js uses the declared value
			static bool box_computed(impl* m, const element::ptr& el, const std::string& prop, std::string& ret);
			static bool origin_computed(impl* m, const element::ptr& el, const std::string& prop, std::string& ret);
			static std::string counter_computed(const element::ptr& el, const std::string& prop);

			static value n_computed_style(const args& in);

			static value n_element_from_point(const args& in);

			// matchMedia: the host's features read the registry and system settings (~100 us a call; YouTube asks
			// hundreds of times while scrolling), so they are kept until the viewport, the document's media or a second
			// passes; parsed queries are kept by their text
			struct media_match_cache
			{
					media_features features;
					float width = -1;
					float height = -1;
					float doc_width = -1;
					float doc_height = -1;
					float resolution = -1;
					int type = -1;
					std::chrono::steady_clock::time_point taken;
					std::unordered_map<std::string, media_query_list_list> queries;
			} media_matches;

			const media_features& match_features();

			static value n_match_media(const args& in);

			static value n_supports(const args& in);

			static value n_register_property(const args& in);

			static value n_ensure_layout(const args& in);

			static value n_viewport(const args& in);

			static value n_inner_size(const args& in);

			static value n_screen(const args& in);

			static value n_permissions_policy(const args& in)
			{
				return in.cx.str(self(in.cx)->h->permissions_policy());
			}

			static value n_window_rect(const args& in);

			static value n_permission(const args& in);

			static value n_notify(const args& in);

			static value n_geolocation(const args& in);

			static value n_webauthn(const args& in);

			static value n_view_transition(const args& in);

			static value n_scroll_to(const args& in);

			static value n_log(const args& in);

			static value n_dt_node_id(const args& in);

			static value n_dt_node(const args& in);

			static value n_dt_eval(const args& in);

			static value n_idb(const args& in);

			static value n_storage(const args& in);

			static value n_tz_canonical(const args& in);

			static value n_tz_offset(const args& in);

			static value n_tz_name(const args& in);

			// run no page code: no traps, getters or Symbol.hasInstance
			static value n_is_proxy(const args& in)
			{
				return in.cx.boolean(in.argc > 0 && in[0].is_proxy());
			}

			static value n_is_error(const args& in)
			{
				return in.cx.boolean(in.argc > 0 && in[0].is_native_error());
			}

			static value n_dt_compiles(const args& in);

			static value n_dt_promise(const args& in);

			static value n_dt_event(const args& in);

			static value n_dt_send(const args& in);

			static value n_dt_command(const args& in);

			static value n_embedded(const args& in)
			{
				return in.cx.boolean(self(in.cx)->h->embedded());
			}

			static value n_embed_send(const args& in);
			static value n_embed_request(const args& in);

			bool modals_blocked(const char* name) const;

			static value n_alert(const args& in);

			static value n_confirm(const args& in);

			static value n_prompt(const args& in);

			static value n_open_window(const args& in);

			static value n_window_op(const args& in);

			static value n_window_opener(const args& in);

			static value n_opener_op(const args& in);

			static value n_close_window(const args& in);

			static value n_download(const args& in);

			static value n_navigate(const args& in);
			static value n_navigate_top(const args& in);
			static value n_page_origin(const args& in);

			static value n_history_entry(const args& in);

			static value n_history_counts(const args& in);

			static value n_encoding_name(const args& in);

			static value n_decode_text(const args& in);

			static value n_resource_timings(const args& in);

			static value n_history_step(const args& in);

			static value n_set_url(const args& in);

			static value n_sandbox(const args& in);

			static value n_devtools_active(const args& in);

			static value n_set_title(const args& in);

			static value n_now(const args& in);

			static value n_user_agent(const args& in);

			static value n_platform_version(const args& in)
			{
				return in.cx.str(js::ua_platform_version());
			}

			static value n_chrome_full_version(const args& in)
			{
				return in.cx.str(js::chrome_full_version());
			}

			static value n_accept_language(const args& in);

			static value n_pdf_viewer(const args& in);

			static value n_time_zone(const args& in);

			static value n_wake_lock(const args& in);

			static value n_hardware_concurrency(const args& in);

			static value n_url(const args& in);

			static value n_referrer(const args& in);

			static value n_document_bytes(const args& in);

			static fetch_request read_request(const args& in, bool& threw);

			static value n_csp(const args& in);

			static std::string read_initiator(const args& in);

			static value n_fetch(const args& in);

			static value n_fetch_start(const args& in);

			static value n_fetch_cancel(const args& in);

			static value n_ws_open(const args& in);

			static value n_ws_send(const args& in);

			static value n_ws_close(const args& in);

			static void terminate_worker(worker_link& link);

			bool workers_busy() const;

			static void run_worker(std::shared_ptr<worker_link> link, std::shared_ptr<host> net, std::string url, std::string source,
			                       bool has_source, std::string name, bool module, std::shared_ptr<webaudio::worklet_pipe> pipe = nullptr);
			void run_worklet_jobs(webaudio::worklet_pipe& pipe);

			static value n_worker_start(const args& in);

			static value n_worker_post(const args& in);

			static value n_worker_terminate(const args& in);

			static value n_worker_post_parent(const args& in);

			static value n_worker_error(const args& in);

			static value n_worker_close(const args& in);

			static value n_serialize(const args& in);

			static value n_deserialize(const args& in);

			static value n_normalize(const args& in);

			static value n_z_create(const args& in);
			static value n_z_push(const args& in);
			static value n_z_free(const args& in);

			static std::u16string utf16_of(const std::string& s);
			static std::string str_arg(const args& in, int index);
			static value string_array(const context& c, const std::vector<std::string>& list);
			static value n_icu_name(const args& in);

			static value n_icu_likely(const args& in)
			{
				return in.cx.str(intl_icu::likely_subtags(int_arg(in, 0), str_arg(in, 1)));
			}

			static value n_icu_values(const args& in)
			{
				return string_array(in.cx, intl_icu::locale_values(int_arg(in, 0), str_arg(in, 1)));
			}

			static value n_icu_week(const args& in);
			static value n_icu_rtl(const args& in);
			static value n_icu_breaks(const args& in);
			static value n_icu_number(const args& in);
			static value n_icu_list(const args& in);
			static value n_icu_supported(const args& in);
			static std::u16string u16_arg(const args& in, int index);
			static value formatted(const context& c, const std::u16string& out, const intl_icu::parts* fields, int category = 0,
			                       int source = -1, int only = -1);
			static value n_icu_number_formatter(const args& in);
			static value n_icu_format_number(const args& in);
			static value n_icu_format_number_range(const args& in);
			static value n_icu_plural(const args& in);

			static value n_icu_plural_categories(const args& in)
			{
				return string_array(in.cx, intl_icu::plural_categories(str_arg(in, 0), int_arg(in, 1)));
			}

			static value n_icu_currency_digits(const args& in)
			{
				return in.cx.int32(intl_icu::currency_digits(str_arg(in, 0)));
			}

			static value n_icu_date_pattern(const args& in)
			{
				return in.cx.str16(intl_icu::date_pattern(str_arg(in, 0), u16_arg(in, 1)));
			}

			static value n_icu_date_style_pattern(const args& in);

			static value n_icu_date_skeleton(const args& in)
			{
				return in.cx.str16(intl_icu::date_skeleton(u16_arg(in, 0)));
			}

			static value n_icu_date_formatter(const args& in)
			{
				return in.cx.int32(intl_icu::date_formatter(str_arg(in, 0), u16_arg(in, 1), u16_arg(in, 2)));
			}

			static value n_icu_format_date(const args& in);
			static value n_icu_interval_formatter(const args& in);
			static value n_icu_format_date_range(const args& in);
			static value n_icu_relative(const args& in);
			static value n_icu_list_parts(const args& in);
			static value n_icu_collator(const args& in);
			static value n_icu_compare(const args& in);
			static value n_icu_collator_info(const args& in);
			static value n_icu_case(const args& in);

			static value n_keyboard_layout(const args& in);
			static value n_gamepads(const args& in);
			static value n_gamepad_rumble(const args& in);

			static value n_font_faces(const args& in);
			static value n_font_state(const args& in);
			static value n_font_data(const args& in);

			static value n_font_installed(const args& in);

			static value n_utf8_encode(const args& in);

			static value n_utf8_decode(const args& in);

			static value n_import_map(const args& in);

			static value n_eval_script(const args& in);

			static value n_compile_function(const args& in);

			static value n_code_like(const args& in);

			static value n_script_position(const args& in);

			static value n_microtask_checkpoint(const args& in);
			static value n_outermost_task(const args& in);

			static value n_set_timer(const args& in)
			{
				return set_timer(in, false);
			}

			// lh.setTask: a timer of ours, numbered apart from the page's
			static value n_set_task(const args& in)
			{
				return set_timer(in, true);
			}

			static value set_timer(const args& in, bool own);

			static value n_frame_window(const args& in);

			static value n_caller_window(const args& in);

			static value n_frame_exists(const args& in);

			static value n_ancestor_origins(const args& in);

			static value n_frame_parent(const args& in);
			static value n_frame_named(const args& in);
			static value n_frame_owner(const args& in);
			static value n_function_to_string(const args& in);

			static value n_bluetooth_available(const args& in)
			{
				return value::boolean(bluetooth_available());
			}

			// performance.memory and navigator.deviceMemory as Chrome gives them: the page's heap without our own scripts'
			// (the snapshot's contexts: an empty page uses ~0.7 MB in Chrome, 14 MB here), exact and read at most every
			// 50 ms, the limit Chrome's V8 has on this much memory, and the memory in GB as a power of two
			static value n_memory_info(const args& in);
			static value n_keep_builtin_to_string(const args& in);
			static value n_set_function_name(const args& in);
			static value n_mark_native(const args& in);
			static value n_called_by_page(const args& in);
			static value n_btoa(const args& in);
			static value n_atob(const args& in);
			static value n_url_parse(const args& in);
			static value n_url_set(const args& in);
			static value n_define_getter(const args& in);
			static value n_event_path(const args& in);
			static value n_event_route(const args& in);
			static value n_route_path(const args& in);
			static value n_event_type(const args& in);
			static value n_hears(const args& in);
			v8::Local<v8::Value> object_of(v8::Isolate* iso, element* el);
			static value n_click(const args& in);
			static value n_click_end(const args& in);
			static int click_at(element* el);
			static bool click_acts(const element* el); // on_click() of el does something
			static value n_heard(const args& in);

			// flags of eventRoute()
			enum route_flags
			{
				route_composed = 1,
				route_window_handler = 2, // the window has a handler for the type
				route_body_handler = 4,   // the handler for the type on <body> is the window's
				route_no_window = 8       // the event ends at the document (load)
			};

			v8::Local<v8::Value> event_route(const context& cx, element* target, string_id type, int flags, size_t depth, int step);

			// the paths of the events being dispatched, for composedPath()
			struct route_path
			{
					struct step
					{
							element::ptr el; // null: the shadow root of the next step's
							element::ptr shown;
					};

					std::vector<step> steps;
					html::document::weak_ptr top; // whose document and window it gets to
					bool to_window = false;

					void clear()
					{
						steps.clear();
						top.reset();
					}
			};

			std::vector<route_path> event_routes;

			node_data::hears_list document_hears, window_hears;
			std::vector<element*> clicking; // click() is running on them: another does nothing
			static value n_control_above(const args& in);
			static value n_click_at(const args& in);
			static value n_private_symbol(const args& in);
			static value n_is_frame(const args& in);
			static value n_frame_name(const args& in);

			static value n_load_fired(const args& in);

			static value n_frame_element(const args& in);

			static value n_frame_post(const args& in);

			static value n_port_send(const args& in);

			static value n_queue_task(const args& in);

			static value n_clear_timer(const args& in);

			static value n_observing(const args& in);

			static value n_raf(const args& in);

			static value n_frames_pending(const args& in);

			static value n_loads_frames(const args& in);

			static value n_gpu_adapter(const args& in);

			static value n_cancel_raf(const args& in);

			static value n_gc(const args& in);

			static value n_undetectable(const args& in);

			static value n_memory(const args& in);

			static jsb::runtime_hooks page_hooks();

			void create_context();

			bool run_dom_js(const context& c);

			void run_doc_init(const context& c);

			struct native
			{
					const char* name;
					int length;
					value (*make)(const context&, const char*, int);
					intptr_t ref; // function callback, also the startup snapshot's external reference
			};

			static const native* native_table(size_t& count);

			static value make_natives(const context& c);

			static bool setup_snapshot(const context& c);
			static bool setup_worker_snapshot(const context& c);
			static bool ensure_snapshot();

			// A page's runtime made ahead: the isolate, its context and the spare frame contexts take ~25 ms after the
			// document arrived and before its first script (YouTube's first frame), so a navigation has them made on a
			// thread of their own while the document downloads. One at most, dropped if no page took it within 30 s.
			struct prepared_runtime
			{
					std::mutex lock;
					std::condition_variable cv;
					std::unique_ptr<jsb::runtime> ready;
					bool making = false;
					std::chrono::steady_clock::time_point made;
			};

			static prepared_runtime& the_prepared();
			static void prepare_runtime_ahead();
			static void trim_prepared();
			static void finish_prepared();
			static std::unique_ptr<jsb::runtime> take_prepared_runtime();

			void init();

			void free_values();

			void retire();

			void free_frame_context();

			void shutdown();
	};
} // namespace yurba::html::js
