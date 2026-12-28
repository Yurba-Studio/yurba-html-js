# API

Namespace `yurba::html::js`. The engine and the host interface are in `yurba/html/js/engine.h`; storage in `web_storage.h`, `idb_store.h`,
`lock_store.h` and `code_cache.h`; the V8 layer in `jsb.h` and `jsb_v8.h`. An engine is driven from one thread at a time, except where
a section says otherwise.

## `yurba::html::js::host`

Everything the engine needs from outside. `fetch`, `console_message`, `navigate`, `schedule` and `content_changed` are
required; every other method has a safe default (deny, nothing, in-memory cookies).

| Area | Methods |
| --- | --- |
| Network | `fetch` (synchronous), `fetch_start`, `fetch_cancel`, `websocket_open`, `websocket_send`, `websocket_close`, `websocket_abort`, `get_cookies`, `set_cookie`, `prefetch_script`, `preload_image`, `resource_timings` |
| Scheduling | `schedule(delay_ms)`: call `run_tasks()` after it; `wake()`: from any thread, call `run_tasks()` soon; `interrupted()`: polled while scripts run, stops the running one |
| Display | `content_changed(layout)`, `get_scroll`, `scroll_to`, `device_pixel_ratio`, `screen_info`, `window_rect`, `fullscreen`, `pip_open`, `pip_close`, `view_transition` |
| Navigation | `navigate`, `reload`, `url_changed`, `history_entry`, `history_step`, `history_counts`, `open_window`, `close_window`, `download` |
| Frames and workers | `frame_connected`, `frames_changed`, `loads_frames`, `frame_focused`, `worker_host(url)` |
| Dialogs and prompts | `alert`, `confirm`, `confirm_action`, `prompt`, `choose_files`, `print_page`, `notification_show`, `notification_close` |
| Permissions and devices | `permission`, `permission_request`, `capture_devices`, `capture_open`, `display_request`, `geolocation_request`, `webauthn_request`, `wake_lock` |
| Identity | `user_agent`, `accept_language`, `time_zone`, `tab_id`, `memory_gb`, `pdf_viewer`, `embedded` |
| Policies | `content_security_policy`, `permissions_policy` |
| DevTools and logs | `console_message_ex`, `devtools_*`, `perf_note(text)`: timing lines for the host's load log |

A request the host answers later takes an id and is answered on the page thread through the engine:
`permission_request` with `permission_result`, `display_request` with `display_result`, `geolocation_request` with
`geolocation_result`, `webauthn_request` with `webauthn_result`, `choose_files` with `files_chosen`.

### Asynchronous downloads

Implement `fetch_start` and `fetch_cancel` (and `websocket_*`), report progress through the given `fetch_events`
(`on_head`, `on_data`, `on_finish`) or `websocket_events`, then `wake()` the engine's thread. Without them the engine
uses the synchronous `fetch`.

## `yurba::html::js::engine`

The script environment of one document, created for a parsed `yurba::html::document` and a `host*`. The order of calls
is fixed:

```mermaid
flowchart LR
    A["document::parse"] --> B["engine(doc, host, url)"] --> C["run_scripts()"] --> D["document::render"] --> E["document_loaded()"]
    E --> F["then, on one thread: run_tasks() / run_animation_frame() / input events"]
```

| Member | What it does |
| --- | --- |
| `run_scripts()` | Runs the parser-inserted scripts, `defer` scripts and modules included. |
| `run_parser_scripts()` | Runs only the parser scripts; `run_tasks()` then runs `defer` scripts and non-async modules, and `DOMContentLoaded` follows them, so the host can paint first. |
| `document_loaded()` | Fires `DOMContentLoaded` and `load`. |
| `run_tasks()` | Runs due timers, promise jobs, network callbacks and posted tasks for about 10 ms at most; returns the ms until the next timer, or -1. |
| `has_animation_frames()`, `run_animation_frame()` | `requestAnimationFrame` callbacks, once per displayed frame. |
| `attach_thread()` | Moves the engine to the calling thread (parsed on a loading thread, then handed to the display thread). |
| `set_background(bool)` | A hidden page: V8 favours memory and shrinks its heap. |
| `history_traverse(delta)` | The host's own Back or Forward to an entry the page added. |
| `save_page(...)` | The document as static HTML without scripts, and the list of files it uses. |
| `prepare_runtime()` | When a navigation starts: makes the next page's script runtime on another thread while its document downloads; `trim_prepared_runtime()` drops one no page took within 30 s, `finish_prepared_runtime()` waits for the thread before the program ends. |

Input and lifecycle events come in through `click`, `mouse_event`, `key_event`, `wheel_event`, `text_input`,
`focus_changed`, `scroll_event`, `resize_event`, `titlebar_area_event`, `visibility_event`, `animation_events`,
`image_loaded`, `files_chosen`, `os_drag` and `print_event`:

```cpp
js.click(el, x, y, client_x, client_y);                  // CSS px; true = preventDefault()
js.mouse_event("mousemove", x, y, client_x, client_y, 0);
js.key_event("keydown", vk, "a", ctrl, shift, alt);
js.text_input("a");                                      // false: no editing host, give it to the document
js.wheel_event(x, y, cx, cy, dx, dy);
```

A script that runs for more than 10 seconds in one task is stopped with a console error. A promise rejected with no
handler by the end of a task fires `unhandledrejection` on the window; the console message follows unless a listener
called `preventDefault()`.

An `<iframe>` gets its own `engine`, constructed with the parent engine: it shares the parent's V8 isolate and thread
and is destroyed first. `host::frame_connected` lets the host make the `about:blank` document at once, because scripts
read `contentWindow` right after `appendChild`. An `<embed>` or `<object>` that is added or changes `src`, `data` or
`type` calls `host::frames_changed`, so the host can show it as a frame (a PDF, for example).

## Process-wide setup

Once, before the first engine:

```cpp
yurba::html::js::set_jit_enabled(true);                         // false = V8 --jitless, no WebAssembly
yurba::html::js::web_storage::set_directory(L"...\\Storage");   // empty = memory only
yurba::html::js::idb_store::set_directory(L"...\\IndexedDB");
yurba::html::js::code_cache::set_directory(L"...\\CodeCache");  // and max_bytes, 96 MB by default
yurba::html::js::set_video_codecs(codecs);                      // optional: VideoEncoder/VideoDecoder
yurba::html::js::set_rtc_engine(factory);                       // optional: WebRTC, made on the first RTCPeerConnection
yurba::html::js::set_worker_container_factory(factory);         // optional: real containers (OffscreenCanvas) in workers
yurba::html::js::prepare_snapshot();                            // optional: build the startup snapshot early, on any thread
```

`set_jit_enabled` fixes V8's flags, so it comes before the first engine and before the snapshot is prepared.
`write_snapshot(file)` and `answer_snapshot_switch()` make [the snapshot file](02-building.md#the-snapshot-file).
`set_rtc_engine` takes a function that returns a `yurba::html::rtc_engine` (`yurba/html/rtc.h`); YurbaHTML-WebRTC's
`yurba::html::rtc::engine` is one. Without it every WebRTC interface exists, but `new RTCPeerConnection()` throws
`NotSupportedError`. Without `set_video_codecs`, `VideoEncoder` and `VideoDecoder` are not defined;
`yurba::html::js::media::video_codecs()` is an implementation on Media Foundation. Without the worker container factory, workers get an inert container and no
canvases. `set_worker_task_hook` lets a host clean up allocator state after V8's background tasks.

Every few seconds, from any thread, `yurba::html::js::trim_caches()` gives memory back: a memory-reducing GC for isolates that went
quiet after their load, preloaded script bodies and sheets nobody took, IndexedDB data nobody used for a while.

## Faster loading

- `host::prefetch_script(url)`: a compiled module imports `url`; start its download now.
- `yurba::html::js::script_data(url, data, len)` and `script_done(url, ok)`, on the network thread: the body of a classic script
  the host preloads. A page with a `<script src>` for it compiles it on a worker while it downloads.
- `run_parser_scripts()` instead of `run_scripts()`: the deferred scripts run from `run_tasks()`, after the host
  painted the first frame.
- `engine::prepare_runtime()` when a navigation starts.

How the engine uses them: [Script loading](04-architecture.md#script-loading).

## History

A page keeps the entries it adds to its history itself (a fragment it goes to, `history.pushState()`) and tells the
host of each, so the host's Back and Forward list can have them too:

- `host::history_entry(url, replace)`: an entry was added without a navigation, or the URL of the current one was
  replaced;
- `host::history_step(delta, in_page)`: a script called `history.back()`, `forward()` or `go()`. With `in_page` the
  page has moved among its own entries and the host only follows; without it the step leaves the page's entries, and
  the host loads the document there;
- `engine::history_traverse(delta)`: the page goes to the entry and fires `popstate` and, between fragments,
  `hashchange`; nothing is loaded.

## Resource timing

`performance.getEntriesByType('resource')` and a `PerformanceObserver` of resources show what
`host::resource_timings(out)` hands over: the resources that finished loading since it was last asked, each with its
URL, its kind (`script`, `stylesheet`, `image`, `font`, empty for a request a script made), how long ago it started,
what it took, and whether the page may see the details (same origin or `Timing-Allow-Origin`).

The page asks when a script reads the entries, and for observers shortly after a load or error event, the end of a
script's request, or a phase of the navigation. Without the method a page has no resource entries; marks, measures and
the navigation entry need nothing from the host.

## Web Authentication

`navigator.credentials.create()` and `get()` with a `publicKey` member, and `PublicKeyCredential`, are written in
`src/dom/22-webauthn.js` in Chrome's shape. The engine converts the options (Chrome's `TypeError` messages, members
read in lexicographic order), rejects what Chrome's renderer rejects (an extension on the wrong call, a user handle
over 64 bytes, no supported algorithm, a second request while one is pending), handles the `AbortSignal`, and builds
the credential objects from the answer. The origin and RP ID rules, the permissions policy, the client data and the
authenticator belong to the host:

```cpp
bool webauthn_request(uint64_t id, const std::string& json, bool opaque);
void webauthn_cancel(uint64_t id);
void webauthn_pick(uint64_t id, double x, double y, double width, double height);
```

- `webauthn_request` starts request `id`. `opaque` is true for a document with an opaque origin (a sandboxed frame).
  `false` refuses at once (the page gets `NotAllowedError`); the default refuses. Answer later, on the page thread,
  with `engine::webauthn_result(id, json)`.
- `webauthn_cancel` stops request `id`: its signal was aborted, or the engine is being destroyed (every pending id is
  cancelled first). The page has already settled it; a later `webauthn_result` for it is ignored.
- `webauthn_pick` comes during a conditional request when the user focuses or clicks a field whose `autocomplete`
  contains `webauthn`: the field's box in the document's CSS pixels, to show the site's passkeys under it.

The request:

```json
{"op": "create" | "get" | "signal" | "available", "options": {...}, "mediation": "optional", "activation": false}
```

`options` is `PublicKeyCredentialCreationOptions` or `PublicKeyCredentialRequestOptions` as plain JSON, every
`BufferSource` as unpadded base64url, defaults filled in (`attestation: "none"`, `userVerification: "preferred"`,
`pubKeyCredParams` of type `public-key` only, ES256 and RS256 when the page gave none). `activation` says whether the
document has a transient user activation (a cross-origin `create()` needs one). `"available"` asks for the feature
statics and has no options; `"signal"` (from `PublicKeyCredential.signal*()`) has `{"rpId": "..."}` and is answered
with `{}` or an error once the host has checked the origin and the RP ID. A conditional `create()` is answered with an
error from its checks, or held until it is cancelled. One `create` or `get` runs at a time per document.

The answer is an error, `{"error": "NotAllowedError", "message": "..."}`, which becomes a `DOMException` of that name,
or:

- `available`: `{"uvpaa": bool, "conditional": bool, "hybrid": bool}`, used by
  `isUserVerifyingPlatformAuthenticatorAvailable()`, `isConditionalMediationAvailable()` and `getClientCapabilities()`;
- `create`:

  ```json
  {"id": "<base64url>", "clientDataJSON": "<the text>", "attestationObject": "<base64url>",
   "authenticatorData": "<base64url>", "transports": ["internal"], "publicKey": "<SPKI base64url>" | null,
   "publicKeyAlgorithm": -7, "attachment": "platform" | "cross-platform" | null,
   "extensions": {"credProps": {"rk": true}, "largeBlob": {"supported": true}, "prf": {"enabled": true, "results": {"first": "..."}}, ...}}
  ```

- `get`: `id`, `clientDataJSON`, `authenticatorData`, `signature`, `userHandle` (or null), `attachment` and
  `extensions` (`appid`, `getCredBlob`, `largeBlob` with `blob` or `written`, `prf` with `results`).

`clientDataJSON` is the exact text the authenticator signed over; the page gets its UTF-8 bytes. The extension outputs
the page reads from `getClientExtensionResults()` keep only the members the answer has, in lexicographic order, with
binary values as `ArrayBuffer`s (`toJSON()` gives them as base64url).

A host on Windows can answer from the system's [WebAuthn API](https://learn.microsoft.com/en-us/windows/win32/api/webauthn/)
(`webauthn.dll`): it makes the origin, RP ID and focus checks in Chrome's order, builds `clientDataJSON` in Chrome's
form, calls the system on a thread of its own, and uses `WebAuthNCancelCurrentOperation` for `webauthn_cancel`.

## Media

`yurba/html/js/media.h`, namespace `yurba::html::js::media`. The engine calls it for `<video>`, `<audio>`, capture,
`MediaRecorder`, speech and Web Audio; a host calls it for its own device pickers and for a GPU process.

| Function or type | What it does |
| --- | --- |
| `create_player(client, video)`, `can_play(type, mse)` | A Media Foundation player; `canPlayType` and `MediaSource.isTypeSupported`. Players are `yurba::display::d2d::video_source`s. |
| `create_stream_player(client, video, audio)` | A player of a `MediaStream`'s tracks. |
| `live_players()` | Players alive now. |
| `frame_sink`, `set_frame_sink(sink)`, `current_frame_sink()` | With a sink set the players hand their frames to it instead of drawing them in this process: shared BGRA textures with a keyed mutex (0 to write, 1 to read), or pixels; no drawing device is made here. |
| `video_codecs()` | `VideoEncoder` and `VideoDecoder` on Media Foundation's synchronous transforms, for `set_video_codecs`. |
| `capture_devices()`, `capture_devices_prefetch()`, `capture_list_devices()` | The camera and microphone list from a cache a worker refreshes; starting that worker early; asking the system now. |
| `capture_open(request, error)` | A camera, a microphone, or with `request.display` a screen or window; any thread. `error` is a DOMException name. |
| `display_list()`, `display_thumbnail(id, w, h, bgra, width, height)`, `display_open(request, error)` | Monitors and windows for `getDisplayMedia`, their thumbnails, a capture of one. |
| `recorder_supports(type)`, `recorder_create(video, audio, options, client)` | `MediaRecorder`. |
| `speech_create(client)` | Speech synthesis on SAPI. |
| `audio_open()`, `set_audio_output(on)`, `audio_decode(bytes, rate, channels, error)` | The default output device on WASAPI; off for a process that plays nothing (`audio_open` then returns null); a file decoded to planar samples, any thread. |

## Stored data in another process

By default the engine keeps `localStorage`, IndexedDB and the code cache itself, in the folders given at process-wide
setup, and `BroadcastChannel` reaches the pages of this process only. A host whose pages run in several processes, none
of which may open the profile, keeps the data in one process and gives the others backends that ask it. Each backend is
set once, before the first engine, instead of the folder.

### Web Storage

```cpp
class my_storage : public yurba::html::js::web_storage::backend {
    std::map<std::string, std::string> load(const std::string& origin) override;   // all of an origin's pairs
    void set(const std::string& origin, const std::string& key, const std::string& value) override;
    void remove(const std::string& origin, const std::string& key) override;
    void clear(const std::string& origin) override;
};
yurba::html::js::web_storage::set_backend(std::make_shared<my_storage>());
```

With a backend, `localStorage` is loaded per origin on first use and then read from memory; each change is applied in
memory and sent to the backend. `sessionStorage` stays in the process. When another process changed an origin's data,
`yurba::html::js::web_storage::changed(origin)` drops the copy here so the next read loads it again.

The process that keeps the data uses the library as usual and learns of every `localStorage` change, its own pages'
and the ones it made for a backend's calls, from `yurba::html::js::web_storage::set_change_hook(fn)`. The hook runs after the
change, outside the library's lock, with the origin.

### IndexedDB

`yurba::html::js::idb_store::backend` has the store's own calls: `load` (all parts of a database), `load_part`, `write` (parts to
write, parts to remove), `write_if`, `drop`, `names` and `generation`. With one set, every `idb_store` call goes to it and
`trim` does nothing. The process that keeps the data answers with the same functions without a backend.

`write_if` writes only if the generation is still the expected one and returns the new one, or 0. The default asks for
the generation and then writes; a backend overrides it to send both as one call, so another process cannot write in
between.

### Locks

`yurba::html::js::lock_store` has the locks IndexedDB transactions and `navigator.locks` wait for. The process that keeps the
data has the table; the others set a `lock_store::backend`, whose calls do not wait:

```cpp
class my_locks : public yurba::html::js::lock_store::backend {
    void acquire(uint64_t ticket, const yurba::html::js::lock_store::request& r) override;   // send
    void release(uint64_t ticket) override;                                                  // send, in order after acquire
    std::vector<yurba::html::js::lock_store::lock_info> query(const std::string& origin) override;
};
yurba::html::js::lock_store::set_backend(std::make_shared<my_locks>());
yurba::html::js::lock_store::deliver(ticket, what, generation);   // an answer that came from the other process
```

The process with the table calls `lock_store::serve(process, ticket, request, on_answer)` and `serve_release` for each
message, and `forget(process)` when the other process ends, which releases all its locks. `process` is any address that
identifies it. `on_answer` runs on whichever thread released the lock. A process's `idb_store` writes and lock releases
must arrive in the order they were sent. A host that sets an `idb_store` backend sets this one too.

### Code cache

`yurba::html::js::code_cache::backend` has `load`, `store`, `seen`, `url_cached`, `mark_url` and `clear`. Setting one turns the
cache on (`enabled()` is true). `kind` is one of `"script"`, `"module"` and `"dom"`.

### BroadcastChannel

```cpp
yurba::html::js::set_broadcast_relay([](const std::string& key, const std::string& bytes) { /* to the other processes */ });
yurba::html::js::broadcast_deliver(key, bytes);   // a post from another process, to this process's channels
```

The relay hears every post of this process's pages after they were delivered here; `key` is the origin, a newline and
the channel name, `bytes` the serialized message. `broadcast_deliver` hands a post to the channels of that key in this
process.

## `yurba::html::js::jsb`

The thin V8 layer (`jsb.h`, `jsb_v8.h`): values, contexts, function templates, wrappers, the startup snapshot. The
engine is built on it, and a program can use it for its own scripts. See the [V8 API](https://v8.dev/docs/embed) for
what it wraps.

Next: [Architecture](04-architecture.md).
