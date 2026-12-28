// Order: document::parse, engine, run_scripts, document::render, document_loaded; then one thread drives it.
#pragma once

#include <yurba/html.h>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace yurba::html
{
	class rtc_engine;
}

namespace yurba::html::js
{
	namespace csp
	{
		class policy_set;
	}

	struct fetch_request
	{
			std::string url;
			std::string method = "GET";
			std::string body; // any bytes
			std::vector<std::pair<std::string, std::string>> headers;
			// fetch() option values
			std::string cache = "default";
			std::string redirect = "follow";
			std::string credentials = "include";
			std::string referrer; // empty = the page, "no-referrer" = none
			int timeout_ms = 0;
			bool keepalive = false; // outlives the page (sendBeacon)
			// Set by the engine; mode empty for its own requests. Same-origin cookies go only to origin, redirects too.
			std::string mode;
			std::string origin;
			std::string initiator = "fetch";
	};

	struct fetch_response
	{
			int status = 0;
			std::string status_text;
			std::string body; // any bytes
			std::string content_type;
			std::string final_url;
			std::vector<std::pair<std::string, std::string>> headers;
			std::string error; // non-empty on a network error
			bool redirected = false;
			// set by the engine: "basic", "cors" or "opaque"
			std::string type = "basic";

			bool ok() const { return error.empty() && status >= 200 && status < 300; }
	};

	// Any thread; on_head (skipped on an early network error), on_data per chunk, then on_finish.
	class fetch_events
	{
		public:
			virtual ~fetch_events() = default;
			virtual void on_head(const fetch_response& head) = 0;
			virtual void on_data(const char* data, size_t len) = 0;
			virtual void on_finish(const std::string& error) = 0;
	};

	// called from any thread
	class websocket_events
	{
		public:
			virtual ~websocket_events() = default;
			virtual void on_open(const std::string& protocol, const std::string& extensions) = 0;
			virtual void on_message(const std::string& data, bool binary) = 0;
			virtual void on_close(int code, const std::string& reason, bool clean, const std::string& error) = 0;
	};

	enum console_level
	{
		console_log,
		console_info,
		console_warn,
		console_error,
		console_debug
	};

	// A resource the page loaded, as performance.getEntriesByType("resource") tells of it.
	struct resource_timing
	{
			std::string url;
			// "script", "stylesheet", "image", "css-image" (an image a style asked for), "font"; empty for a request a
			// script made; "navigation" for the document itself (its navigation timing entry)
			std::string kind;
			double start_ago = 0; // ms from its start to the moment it is handed over
			double duration = 0;  // ms
			// ms each, -1 when not known
			double dns = -1;
			double connect = -1;
			double tls = -1;
			double wait = -1;
			double receive = -1;
			long long received = 0; // bytes on the wire
			long long decoded = 0;  // bytes after Content-Encoding is undone (0: not counted, as received)
			std::string encoding;   // its Content-Encoding ("br", "gzip"), empty for none
			int status = 0;
			bool from_cache = false;
			// same origin as the page, or the response allows the page to see its timing (Timing-Allow-Origin)
			bool timing_allowed = false;
	};

	// Called on the engine's thread unless noted.
	class host
	{
		public:
			virtual ~host() = default;
			virtual fetch_response fetch(const fetch_request& request) = 0;

			// false: no async downloads, the engine falls back to fetch()
			virtual bool fetch_start(uint64_t& /*id*/, const fetch_request& /*request*/, std::shared_ptr<fetch_events> /*events*/)
			{
				return false;
			}

			virtual void fetch_cancel(uint64_t /*id*/) {}

			virtual bool websocket_open(uint64_t& /*id*/, const std::string& /*url*/, const std::vector<std::string>& /*protocols*/,
			                            std::shared_ptr<websocket_events> /*events*/)
			{
				return false;
			}

			virtual void websocket_send(uint64_t /*id*/, const std::string& /*data*/, bool /*binary*/) {}

			// code 0 = none
			virtual void websocket_close(uint64_t /*id*/, int /*code*/, const std::string& /*reason*/) {}

			virtual void websocket_abort(uint64_t /*id*/) {}

			// any thread; the host should soon call engine::run_tasks()
			virtual void wake() {}

			// polled during scripts; true stops the script with an uncatchable error
			virtual bool interrupted() { return false; }

			virtual void console_message(console_level level, const std::string& text) = 0;

			// while devtools are open; json holds the arguments
			virtual void console_message_ex(console_level level, const std::string& text, const std::string& /*json*/)
			{
				console_message(level, text);
			}

			// node id 0 = none
			virtual int devtools_node_id(const html::element::ptr& /*el*/) { return 0; }

			virtual html::element::ptr devtools_node(int /*id*/) { return nullptr; }

			virtual void devtools_event(const std::string& /*json*/) {}

			virtual void devtools_send(const std::string& /*json*/) {}

			virtual void devtools_command(const std::string& /*cmd*/, const std::string& /*arg*/) {}

			// Embedded view: window.yurba; json is empty for undefined.
			virtual bool embedded() { return false; }

			// The host shows PDF documents itself: navigator.pdfViewerEnabled, and the plugins and MIME types browsers
			// list for it.
			virtual bool pdf_viewer() { return false; }

			virtual void embed_message(const std::string& /*type*/, const std::string& /*json*/) {}

			// answered by engine::embed_respond on the engine's thread; id is unique per process
			virtual void embed_request(uint64_t /*id*/, const std::string& /*type*/, const std::string& /*json*/) {}

			virtual void navigate(const std::string& url) = 0;

			// location.replace(): the new document takes the history entry of this one, which Back then skips. Without an
			// override it is a plain navigation, which adds an entry.
			virtual void navigate_replace(const std::string& url) { navigate(url); }

			// A page of another window or frame asked: initiator is its URL (the Referer, whether the request is same-site).
			virtual void navigate_by(const std::string& url, const std::string& /*initiator*/, bool replace)
			{
				replace ? navigate_replace(url) : navigate(url);
			}

			// location.reload(): loads url again even when it has a fragment (navigate() to the shown URL with a fragment
			// only scrolls)
			virtual void reload(const std::string& url) { navigate(url); }

			// A host that shows frames creates the about:blank document now (scripts reach it at once) and returns true.
			virtual bool frame_connected(const html::element::ptr& /*iframe*/) { return false; }

			// true if the host loads iframe src documents: the load event then waits for them
			virtual bool loads_frames() { return false; }

			// the page's focus moved to this host's frame (keys go there from now on)
			virtual void frame_focused() {}

			// call engine::run_tasks() after delay_ms; may be ignored while the page loads
			virtual void schedule(double delay_ms) = 0;
			virtual void content_changed(bool layout) = 0;

			// CSS px
			virtual void get_scroll(double& x, double& y) { x = y = 0; }

			virtual void scroll_to(double /*x*/, double /*y*/) {}

			// op: 0 freeze what is shown, 1 fade it out over the update in ms, 2 skipped
			virtual void view_transition(int /*op*/, double /*ms*/) {}

			// 0 undecided, 1 granted, 2 denied; request = ask now if undecided
			virtual int permission(const std::string& /*name*/, bool /*request*/) { return 2; }

			// one prompt; answer via engine::permission_result; false = all denied
			virtual bool permission_request(uint64_t /*id*/, const std::vector<std::string>& /*names*/) { return false; }

			// The engine checks no permissions here; the host must. done runs on any thread.
			virtual std::vector<html::capture_device> capture_devices() { return {}; }

			virtual void capture_open(const html::capture_request& /*request*/,
			                          std::function<void(std::shared_ptr<html::capture_source>, const std::string&)> done)
			{
				done(nullptr, "NotAllowedError");
			}

			virtual std::string capture_public_id(const std::string& id) { return id; }

			// answer via engine::display_result; false = no picker
			virtual bool display_request(uint64_t /*id*/, bool /*audio*/, const std::string& /*surface*/) { return false; }

			// answer via engine::files_chosen; false = no dialog
			// value: #rrggbb; answered by engine::color_chosen. False: there is no dialog
			virtual bool choose_color(uint64_t /*id*/, const std::string& /*value*/) { return false; }

			virtual bool choose_files(uint64_t /*id*/, bool /*multiple*/, const std::string& /*accept*/, bool /*directory*/)
			{
				return false;
			}

			virtual void print_page() {}

			virtual void capture_changed(bool /*camera*/, bool /*microphone*/, bool /*screen*/) {}

			virtual void notification_show(uint64_t /*id*/, const std::string& /*title*/, const std::string& /*body*/) {}

			virtual void notification_close(uint64_t /*id*/) {}

			// answer via engine::geolocation_result
			virtual bool geolocation_request(uint64_t /*id*/, bool /*high_accuracy*/) { return false; }

			// The style sheet this link last loaded came from another origin with a CORS answer that lets the page read it
			// (a link with crossorigin, cors::check_response passed). Without that its rules are closed to scripts.
			virtual bool stylesheet_shared(const html::element::ptr& /*link*/) { return false; }

			// Web Authentication (navigator.credentials.create/get with publicKey): json is {"op", "options", "mediation",
			// "activation"} with binary members as base64url (dom/22-webauthn.js); opaque: the document's origin is opaque
			// (a sandboxed frame), which the host can't see. Answer via engine::webauthn_result; false = no authenticator
			// support (the page gets NotAllowedError).
			virtual bool webauthn_request(uint64_t /*id*/, const std::string& /*json*/, bool /*opaque*/) { return false; }

			// the page aborted the request or went away
			virtual void webauthn_cancel(uint64_t /*id*/) {}

			// a pending conditional request: the user focused its passkey field, here in document CSS px
			virtual void webauthn_pick(uint64_t /*id*/, double /*x*/, double /*y*/, double /*width*/, double /*height*/) {}

			virtual double device_pixel_ratio() { return 1; }

			// the same Chrome as the network layer's User-Agent and platform_version.cpp
			virtual std::string user_agent()
			{
				return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
			}

			virtual std::string accept_language() { return "en-US,en;q=0.9"; }

			// IANA name, "" if unknown
			virtual std::string time_zone() { return ""; }

			virtual void wake_lock(bool /*on*/) {}

			virtual void fullscreen(bool /*on*/) {}

			// the PiP window releases the player when it closes; actions come to engine::pip_event
			virtual bool pip_open(std::weak_ptr<html::media_player> /*player*/, int /*width*/, int /*height*/, bool /*playing*/)
			{
				return false;
			}

			virtual void pip_close() {}

			virtual void pip_playing(bool /*playing*/) {}

			virtual void audible_changed(bool /*audible*/) {}

			// re-read engine::wheel_listeners
			virtual void wheel_listeners_changed() {}

			// Where the shown image of this URL came from after redirects, empty if it is not known (the engine then goes by
			// url itself). An image from another origin makes a canvas it is drawn into unreadable.
			virtual std::string image_final_url(const std::string& /*url*/) { return {}; }

			// CSS px: monitor w, h, then work area w, h, left, top; false = use the viewport
			virtual bool screen_info(double /*out*/[6]) { return false; }

			// CSS px on the screen: the window's left, top, width, height, then the viewport's left, top; false = unknown
			virtual bool window_rect(double /*out*/[6]) { return false; }

			// the machine's memory in GB (navigator.deviceMemory, performance.memory's limit); the default asks the system,
			// so a worker (whose host is this one) reports what its page does
			virtual double memory_gb();

			virtual void alert(const std::string& /*text*/) {}

			// confirm_action is for browser pages; button is the action button's text
			virtual bool confirm_action(const std::string& text, const std::string& /*button*/) { return confirm(text); }

			virtual bool confirm(const std::string& /*text*/) { return false; }

			virtual bool prompt(const std::string& /*text*/, const std::string& /*value*/, std::string& /*result*/) { return false; }

			// window: the engine's token for the new window (0 for noopener), which that tab's documents give back as
			// opened_window(); window.open() returns a proxy of it and the new window's opener points back
			virtual void open_window(const std::string& /*url*/, uint64_t /*window*/) {}

			// the token of open_window() this top-level page's tab was opened with, 0 if no script opened it
			virtual uint64_t opened_window() { return 0; }

			// window.close() of a window a script opened: the host closes its tab
			virtual void close_window() {}

			// data: a blob: URL's bytes, null for other URLs
			virtual void download(const std::string& /*url*/, const std::string& /*name*/, const std::string* /*data*/,
			                      const std::string& /*type*/)
			{
			}

			// changed without a navigation
			virtual void url_changed(const std::string& /*url*/) {}

			// The page added an entry to its history without a navigation (a fragment, history.pushState()), or
			// replace: gave the current entry another URL. url is the page's URL at that moment.
			virtual void history_entry(const std::string& /*url*/, bool /*replace*/) {}

			// A script moved through the history by delta entries. in_page: among the entries of the page itself,
			// which it has done; otherwise to another document, which is the host's to load.
			virtual void history_step(int /*delta*/, bool /*in_page*/) {}

			// The tab's entries before and after this document's own (history.length counts them all, as Chrome's
			// joint session history): asked once as the document is made.
			virtual void history_counts(int& before, int& after) { before = after = 0; }

			// ms since the navigation that brought this document began (its request started): the page's clock
			// (performance.timeOrigin, performance.now()) starts there, as Chrome's does, not when the engine was made
			virtual double navigation_age_ms() { return 0; }

			// The document's Permissions-Policy response headers joined with ", " ("" = none). A feature it turns off
			// reads as denied (permissions.query, featurePolicy), as in Chrome.
			virtual std::string permissions_policy() { return ""; }

			// The resources that finished loading since the last call, oldest first. The page asks when a script reads
			// its performance entries, so a host that keeps none costs nothing.
			virtual void resource_timings(std::vector<resource_timing>& /*out*/) {}

			virtual void animation_frames_requested() {}

			virtual void frames_changed() {}

			// a script the page will soon fetch() (an imported module): start downloading it
			virtual void prefetch_script(const std::string& /*url*/) {}

			// run_parser_scripts is about to run this parser script (document thread, the engine's isolate locked)
			virtual void parser_script_due(const html::element::ptr& /*script*/) {}

			// timing line for the host's load log (deferred and module scripts, after the first frame)
			virtual void perf_note(const std::string& /*text*/) {}

			// detached images only; answer via engine::image_loaded
			virtual void preload_image(const std::string& /*src*/) {}

			// keys sessionStorage; 0 = the engine is its own tab
			virtual uint64_t tab_id() { return 0; }

			// Used only by the worker's thread and may outlive this host; nullptr = no workers.
			virtual std::shared_ptr<host> worker_host(const std::string& /*url*/) { return nullptr; }

			// queried once, when the engine is created
			virtual std::shared_ptr<const csp::policy_set> content_security_policy() { return nullptr; }

			// get_cookies excludes HttpOnly cookies; the defaults keep an in-memory list
			virtual std::string get_cookies(const std::string& /*url*/)
			{
				std::string ret;
				for(const auto& c : m_cookies)
				{
					if(!ret.empty()) ret += "; ";
					ret += c.first + "=" + c.second;
				}

				return ret;
			}

			virtual void set_cookie(const std::string& /*url*/, const std::string& value)
			{
				std::string pair = value.substr(0, value.find(';'));
				size_t eq = pair.find('=');
				std::string name = pair.substr(0, eq);

				while(!name.empty() && name.back() == ' ')
					name.pop_back();
				while(!name.empty() && name.front() == ' ')
					name.erase(0, 1);

				if(name.empty()) return;

				for(auto it = m_cookies.begin(); it != m_cookies.end(); ++it)
				{
					if(it->first == name)
					{
						m_cookies.erase(it);
						break;
					}
				}

				// An expired cookie only deletes the existing one.
				std::string lower = value;
				for(auto& c : lower)
					c = (char) tolower((unsigned char) c);

				size_t max_age = lower.find("max-age=");
				if(max_age != std::string::npos && atoi(lower.c_str() + max_age + 8) <= 0) return;
				if(lower.contains("expires=") && lower.contains("expires=thu, 01 jan 1970")) return;

				m_cookies.emplace_back(name, eq == std::string::npos ? "" : pair.substr(eq + 1));
			}

		protected:
			std::vector<std::pair<std::string, std::string>> m_cookies;
	};

	struct worker_link;

	// for documents that outlive their own container
	html::document_container* inert_container();

	// BroadcastChannel between processes: a post of this process's pages also goes to the relay, and deliver hands
	// another process's post to this process's channels. key: origin + "\n" + channel name.
	void set_broadcast_relay(std::function<void(const std::string& key, const std::string& bytes)> relay);
	void broadcast_deliver(const std::string& key, const std::string& bytes);

	// The tab (host::tab_id) is gone: a window a script opened in it reads as closed to its opener.
	void window_tab_closed(uint64_t tab);
	// a window a page of this tab opened is still open: the tab waits for its messages (it is not put to sleep)
	bool tab_has_open_windows(uint64_t tab);

	// Read once when the first engine starts; off also disables WebAssembly.
	void set_jit_enabled(bool on);
	bool jit_available();
	bool jit_active();
	// on its own thread; call after set_jit_enabled, which fixes the engine flags
	void prepare_snapshot();
	// Makes the snapshot and writes it to a file. As <program>.snapshot.bin next to the exe or dll the engine is linked
	// into, it saves the first start from making it (yurba_add_snapshot in cmake/YurbaSnapshot.cmake).
	bool write_snapshot(const std::wstring& file);
	// First in main: with --write-snapshot=<file> on the command line, write_snapshot and the end of the process.
	void answer_snapshot_switch();
	// Network thread: chunks of a preloaded classic script, then its end. A page with a <script src> for this URL
	// compiles it on a worker as it arrives.
	void script_data(const std::string& url, const char* data, size_t len);
	void script_done(const std::string& url, bool ok);
	// now and then (the host's housekeeping): process-wide caches let go of what no page took, and pages whose scripts
	// went quiet shrink their JS heaps
	void trim_caches();
	// Called on V8 worker threads after background tasks, so the host can collect their allocator heaps.
	void set_worker_task_hook(void (*hook)());
	// backs VideoEncoder/VideoDecoder in pages and workers (undefined without it); set before engines start
	void set_video_codecs(std::shared_ptr<html::video_codecs> codecs);
	// backs RTCPeerConnection (pages without it have only the inert stubs); called on first use, from page threads,
	// so it may load the WebRTC library then. Set before engines start.
	void set_rtc_engine(std::function<std::shared_ptr<html::rtc_engine>()> factory);
	// Makes workers' document containers on the worker thread (OffscreenCanvas draws through them). Without it
	// workers get an inert container and no canvases.
	void set_worker_container_factory(std::function<std::shared_ptr<html::document_container>()> factory);

	// code addresses that forced whole-page repaints, with counts since the last call
	std::vector<std::pair<const void*, uint64_t>> take_unknown_damage_sites();

	class engine
	{
		public:
			engine(const html::document::ptr& doc, host* h, const std::string& url, std::shared_ptr<worker_link> worker = nullptr);
			// A frame: shares parent's runtime and thread. Must be destroyed before parent.
			engine(const html::document::ptr& doc, host* h, const std::string& url, engine& parent,
			       const html::element::ptr& frame_element);
			~engine();
			// a navigation started: the next page's script runtime is made on another thread while its document downloads
			static void prepare_runtime();
			// drops one no page took within 30 s (a navigation that became a download)
			static void trim_prepared_runtime();
			// waits for the thread that makes one: V8 must not go away under it when the program ends
			static void finish_prepared_runtime();
			engine(const engine&) = delete;
			engine& operator=(const engine&) = delete;

			// moves the engine to the calling thread; never use it from two at once
			void attach_thread();

			void run_scripts();
			// run_scripts minus deferred ones (defer, non-async modules), which run_tasks runs before DOMContentLoaded,
			// so the host can paint first as browsers do
			void run_parser_scripts();
			// call after the first layout; if deferred scripts are pending, load fires after them
			void document_loaded();
			void frame_loaded(const html::element::ptr& el);
			// For a frame's engine, after document_loaded(): true when its document's load event has not fired yet (a
			// script it inserted is still loading); the owner's iframe then gets its load event when that fires, and
			// the host does not call frame_loaded() itself.
			bool defer_frame_load();

			// Returns the delay of the next timer in ms, or -1.
			double run_tasks();
			// not counting WebSockets
			int pending_requests() const;
			// call run_animation_frame every frame while has_animation_frames()
			bool has_animation_frames() const;
			void run_animation_frame();

			// Test pages only: global __yhTest exposes trusted event dispatch.
			void expose_test_hooks();
			void freeze_time();
			void advance_time(double ms);
			// Virtual time; waits for the network in real time up to network_wait_ms. Returns the tasks run.
			int run_until_idle(double max_ms, int max_tasks = 10000, double network_wait_ms = 20000);

			// The keys and buttons held during this thread's mouse events from now on. modifiers as in DevTools' Input domain
			// (1 Alt, 2 Ctrl, 4 Meta, 8 Shift), buttons as in MouseEvent.buttons; -1: what the presses and releases say.
			static void set_input_state(int modifiers, int buttons = -1);
			// CSS px: x, y in the document, client_x, client_y in the window; true = preventDefault()
			bool click(const html::element::ptr& el, double x, double y, double client_x, double client_y);
			bool mouse_event(const char* type, double x, double y, double client_x, double client_y, int button);
			bool key_event(const char* type, int key_code, const std::string& key, bool ctrl, bool shift, bool alt);
			using test_input_fn =
				std::function<void(const std::string& kind, double x, double y, int button, const std::string& key, int modifiers)>;
			void set_test_input(test_input_fn fn);
			// cancelable = false: the browser already scrolled
			bool wheel_event(double x, double y, double client_x, double client_y, double delta_x, double delta_y, bool cancelable = true,
			                 bool ctrl = false);
			// blocking: elements with non-passive listeners; whole: one is on window or document
			bool wheel_listeners(std::vector<html::element::ptr>* blocking, bool* whole);
			void control_event(const html::element::ptr& el, const char* type);
			// value: #rrggbb, empty if canceled
			void color_chosen(uint64_t id, const std::string& value);
			// beforeinput (and textInput for typed text) before the user edits a field; true cancels the edit
			bool before_input(const html::element::ptr& el, const char* input_type, const std::string* data);
			// the user starts a text selection at node: true when a listener canceled selectstart
			bool select_start(const html::element::ptr& node);
			// for document_container::pattern_matches
			int pattern_matches(const std::string& pattern, const std::string& value);
			// document_container::on_focus_frame: the frame of owner (an <iframe> of this document), or this document's own
			// (null), takes the focus. Also the host's when the user clicks into a frame.
			void frame_focus(const html::element::ptr& owner);
			// document_container::on_focus_leaving (blur, focusout) and on_focus_changed (focus, focusin)
			void focus_leaving(const html::element::ptr& old_el, const html::element::ptr& next);
			void focus_changed(const html::element::ptr& old_el, const html::element::ptr& new_el);
			// document_container::on_focus_unfocusable: schedules the focus fixup task (run_tasks runs it); safe inside a
			// script's layout query
			void focus_unfocusable();
			// the page's view gained or lost the keyboard focus (window focus and blur events); initial: the state a new
			// page starts in, no event
			void view_focus(bool focused, bool initial = false);
			bool submit_event(const html::element::ptr& form, const html::element::ptr& submitter);
			void scroll_event();
			void elements_scrolled(const std::vector<html::element::ptr>& elements);
			void resize_event();
			// media features changed without a resize (the colour scheme): matchMedia's change events
			void media_features_event();
			// navigator.windowControlsOverlay: the part of the page's title bar the window's buttons leave free, in CSS px;
			// null: the window draws no buttons over the page. initial: what a new page starts with, no geometrychange.
			void titlebar_area_event(const html::position* area, bool initial = false);
			void visibility_event(bool visible);
			// Whatever draws the canvases lost them all (the GPU process died): those of the document, its frames and its
			// workers are made again, blank; 2D contexts get contextlost and contextrestored, WebGL ones show their last
			// frame again.
			void canvases_lost();
			// the host's Back or Forward to an entry the page added itself: the page goes there (popstate, hashchange)
			void history_traverse(int delta);
			// the tab was hidden or shown (no event, see visibility_event): the isolate saves memory while hidden
			void set_background(bool background);
			// A video of this document scrolled out of the view (shown = false) or back. A silent one that plays unseen
			// lets go of its decoder after a moment, as in a hidden tab (media_player::suspend_playing), and takes it
			// back when shown again; the page sees it playing all along. False: no player for it yet.
			bool set_media_shown(const std::shared_ptr<html::element>& el, bool shown);
			void animation_events(const std::vector<html::animation_event>& events);
			void layout_event();
			void mouse_leave();
			void image_loaded(const std::string& url, bool ok);
			// fires load or error for a <link> sheet the host loaded via import_css_async
			void stylesheet_loaded(const html::element::ptr& link, bool ok);
			void images_loaded(const std::vector<std::pair<std::string, bool>>& images);
			// type: "click" or "close"
			void notification_event(uint64_t id, const std::string& type);
			void fullscreen_exited();
			// the host presented the document's first frame: the paint timing entries (first-paint, first-contentful-paint)
			void first_paint();
			// "closed", "back" or "toggle"
			void pip_event(const std::string& type);
			// invisible to the page
			void set_audio_muted(bool muted);
			void stop_capture();
			// false: no editing host has focus, the document should take the text
			bool text_input(const std::string& text);
			void selection_changed();
			// UTF-8 paths the page may then read; empty if canceled
			void files_chosen(uint64_t id, const std::vector<std::string>& paths);
			void print_event(bool before);
			// Returns the accepted effect: 0 none, 1 copy, 2 move, 3 link. Dropped paths become readable by the page.
			int os_drag(const char* type, double x, double y, double cx, double cy, const std::vector<std::string>& types,
			            const std::vector<std::string>& paths = {}, const std::string& text = {}, const std::string& html = {});
			// per name: 1 granted, 2 denied, 0 dismissed
			void permission_result(uint64_t id, const std::vector<int>& states);
			// empty video = refused, error names the DOMException
			void display_result(uint64_t id, const std::string& video, const std::string& audio, const std::string& error);
			// error: 0 none, 1 permission denied, 2 position unavailable
			void geolocation_result(uint64_t id, int error, double latitude, double longitude, double accuracy);
			// json: the credential or {"error", "message"} (host::webauthn_request)
			void webauthn_result(uint64_t id, const std::string& json);
			void eval(const std::string& code, const std::string& filename = "<eval>");
			// json empty = undefined
			void embed_message(const std::string& type, const std::string& json);
			// !ok rejects with json as the Error message; unknown ids are ignored
			void embed_respond(uint64_t id, bool ok, const std::string& json);
			// draws a <select>'s options inside the page
			void embed_select(const html::element::ptr& el);

			// JSON params and result; the agent answers only within the call
			std::string devtools_call(const std::string& method, const std::string& params);
			void devtools_message(const std::string& json);
			bool blob_data(const std::string& url, std::string& data, std::string& type);
			// Save page as: JSON {html, resources: [{url, name, kind}], type, url} or {error}; files_dir names the folder
			// the HTML points its resources at ("complete"), empty for HTML only.
			std::string save_page(bool complete, const std::string& files_dir);

			// all the garbage at once, tens of ms with a big heap; the engine also collects by itself
			void collect_garbage();
			size_t memory_used() const;
			// V8's own pages; its malloc'ed memory is the host's
			size_t memory_committed() const;
			std::string memory_report() const;
			std::string stats() const;
			const html::document::ptr& document() const;
			const std::string& url() const;
			bool loading() const;

		private:
			struct impl;
			std::unique_ptr<impl> m;
			friend void prepare_snapshot();
			friend bool write_snapshot(const std::wstring& file);
	};
} // namespace yurba::html::js
