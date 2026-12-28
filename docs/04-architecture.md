# Architecture

## The pieces

```mermaid
flowchart LR
    H["host (the program)<br/>fetch, websocket, timers<br/>navigation, dialogs, permissions, devices"]
    E["engine<br/>__yh natives, event loop<br/>src/dom/*.js (DOM, Web APIs)"]
    D["YurbaHTML document<br/>tree, styles, layout"]
    E --> H
    E --> D
```

- **C++ (`src/engine/`, `src/*.cpp`)**: about 420 native functions on a hidden object `__yh`, which read and change the
  YurbaHTML tree, run layout queries, start network requests through the host, and drive timers and events. Next to
  them: Web Crypto (`js_crypto.cpp`), Web Audio rendering (`web_audio.cpp`), Clear Key EME (`eme.cpp`),
  WebGL on ANGLE (`webgl.cpp`), `Intl` data and time zones from Windows' ICU (`intl_icu.cpp`, `time_zone.cpp`),
  gamepads and the keyboard layout (`device_input.cpp`), the Chrome version (`platform_version.cpp`), storage
  (`web_storage.cpp`, `idb_store.cpp`, `lock_store.cpp`, `code_cache.cpp`), media on Media Foundation, WASAPI and SAPI (`src/media/`).
- **JavaScript (`src/dom/*.js`)**: the DOM and Web API classes themselves, on top of `__yh`.
- **The V8 layer (`jsb.h`, `jsb_v8.h`, `jsb_v8.cpp`)**: values, contexts, function templates, wrappers, the startup
  snapshot, module loading and streaming compiles.

## Source layout

```
include/         yurba/html/js/engine.h (engine, host), jsb.h, jsb_v8.h, web_storage.h, idb_store.h, lock_store.h, code_cache.h, cors.h,
                 csp.h, eme.h, webgl.h, media.h
src/engine/      engine::impl, its member functions spread over files by area
src/dom/         the DOM and Web APIs in JavaScript
src/             the V8 layer, crypto, audio, EME, WebGL, Intl, storage; webgl_gen.inc is generated
src/media/       players, WebCodecs, capture, screen capture, MediaRecorder, audio output and decoding, speech
tools/           embed-dom.ps1, webgl/ (the WebGL generator), v8/ and angle/ (their builds), export-deps.ps1, tests/
third_party/     BoringSSL and the simdutf header, plain sources with their licences
```

The engine is one class, `engine::impl` (`src/engine/js_engine_impl.h`):

| File | What it holds |
| --- | --- |
| `js_engine.cpp` | The public `yurba::html::js::engine` calls, the native table, contexts, the startup snapshot, workers |
| `js_engine_runtime.cpp` | Frames and their windows, wrappers, text pieces, tasks, exceptions, timers, modules |
| `js_engine_dom.cpp` | Node natives, native members, attributes, serializing, cloning, inserting, queries, style sheets |
| `js_engine_lists.cpp` | Live lists: `childNodes`, `children`, `getElementsBy*` |
| `js_engine_layout.cpp` | Layout on demand, transforms, element rectangles, intersection geometry, scrolling |
| `js_engine_computed.cpp` | Computed values from the cascade, `getComputedStyle` |
| `js_engine_canvas.cpp` | Form controls, the 2D canvas, WebGL |
| `js_engine_media.cpp` | Video frames and codecs, capture, media elements, MSE and EME, WebRTC, Web Audio |
| `js_engine_net.cpp` | Request checks and CORS, network events, `fetch`, WebSocket, workers' messages |
| `js_engine_page.cpp` | Fullscreen, picture-in-picture, files, selection and caret, clipboard, devices, forms, focus |
| `js_engine_window.cpp` | Hit tests, media queries, viewport and screen, permissions, storage, dialogs, navigation |
| `js_engine_script.cpp` | `normalize`, compression, `Intl`, fonts, text encoding, eval, frame access, animation frames |

## The DOM in JavaScript

`src/dom/*.js` start with `const lh = global.__yh;` and build the web platform from it. They run as one script,
`dom.js`, in name order, so the order of the files matters:

| File | Area |
| --- | --- |
| `01-core.js` | Events and `EventTarget`, `Node`/`Element`/`Document` and the tree APIs, `style` (with value checks against the engine's parser), selectors, mutation observers, Web Animations timing |
| `02-window.js` | `window`, `navigator` (with `userAgentData`), `location`, `history`, timers, `fetch`/XHR, URL, encoding, streams, `Storage`, WebSocket, Blob/File, messaging, observers |
| `03-canvas.js` | Canvas 2D (records `canvas_call`s for the container), `ImageData`, `ImageBitmap`, `OffscreenCanvas` |
| `04-intl.js` | The `Intl` APIs V8 lacks without ICU: `Segmenter` and the locale data around it; formatting through Windows' `icu.dll`, else a JavaScript fallback that covers mostly en-US |
| `05-crypto.js` | `crypto.getRandomValues`, `SubtleCrypto` over the natives in `js_crypto.cpp` (BoringSSL) |
| `06-worker.js` | Dedicated and shared workers, worklets (`AudioWorkletProcessor`) |
| `07-media.js` | `HTMLMediaElement`, text tracks, Media Source Extensions, EME, picture-in-picture |
| `08-devtools.js` | The in-page DevTools agent (console, evaluation, object inspection) and host objects of built-in `about:` pages |
| `09-tags.js` | Missing interface globals, `Symbol.toStringTag` |
| `10-idb.js` | IndexedDB |
| `11-audio.js` | The Web Audio node graph (rendered natively in `web_audio.cpp`), `MediaStreamAudioDestinationNode` |
| `12-capture.js` | `getUserMedia`, `getDisplayMedia`, `MediaStream`, `MediaRecorder`, `canvas.captureStream()`, the tracks peer connections receive |
| `13-editing.js` | `Selection`, `Range`, clipboard, `DataTransfer`, editing commands |
| `14-files-dnd.js` | `FileList`, `<input type=file>`, drag and drop with files from the OS |
| `15-speech.js` | Speech synthesis |
| `16-webgl.js` | WebGL 1 and 2; the simple methods are generated (see [WebGL](#webgl)) |
| `17-webcodecs.js` | `VideoFrame`, `EncodedVideoChunk`, `VideoEncoder`, `VideoDecoder`, `MediaStreamTrackProcessor` |
| `17-webrtc.js` | `RTCPeerConnection`, `RTCDataChannel`, senders, receivers, transceivers, `getStats()`, encoded transforms (`RTCRtpScriptTransform`, `createEncodedStreams()`; a worker's side through `lh.rtcWorkerInit`); the engine behind it comes from `set_rtc_engine` |
| `18-geometry.js` | `DOMMatrix`, `DOMPoint`, `DOMQuad` (and the names `WebKitCSSMatrix`, `SVGMatrix`, `SVGPoint`) |
| `19-svg.js` | The SVG DOM beyond the element classes: where a shape is on the page, animated lengths, transform and point lists, path lengths, text measuring |
| `20-reflect.js` | Attribute reflection, newer event handlers, legacy APIs |
| `21-css-values.js` | Declaration values as Chrome writes them back: `width: 0` is `0px`, `#FFF` is `rgb(255, 255, 255)`, `calc(1px + 2px)` is `calc(3px)` |
| `21-cssom.js` | Style sheets, rules, `CSSStyleDeclaration`, Typed OM pieces |
| `22-computed.js` | Computed values as Chrome writes them: the canonical form of a longhand the engine hands over as tokens (gradients, easings, grid tracks, paths) and shorthands put together from their longhands |
| `22-platform.js` | Compression streams, `FontFace`, `ElementInternals`, custom states, many smaller APIs |
| `22-webauthn.js` | `navigator.credentials` with `publicKey`, `PublicKeyCredential` |
| `23-shape.js` | Moves members of `navigator`, `history`, `screen`, `performance` to their prototypes, hides internal fields behind accessors |
| `24-savepage.js` | "Save page as": the document as static HTML without scripts, and the files it uses (`engine::save_page`) |
| `24-xpath.js` | XPath |
| `25-embed.js` | `window.yurba`, the message bridge for embedded views; present only when `host::embedded()` is true |
| `26-native.js` | `Function.prototype.toString` prints `[native code]` for platform functions; comes after every file that defines interfaces |
| `27-conform.js` | Generated: each member on the prototype Chrome has it on, with Chrome's `length` and flags |
| `28-stubs.js` | Generated: the global interfaces Chrome has and this engine lacks, as stubs of Chrome's shape |
| `29-order.js` | Generated: the own property names of the global object and the interfaces in Chrome's order; then makes the IDL constants non-configurable |
| `30-fast.js` | Runs last: native functions in place of the hottest members' JavaScript (see [Native members](#native-members)) |

`27-conform.js`, `28-stubs.js` and `29-order.js` come from generators that compare with headless Chrome
(`protofix-gen.mjs`, `stubgen.mjs`, `poolorder-gen.mjs` in `YurbaBrowser/tools/compat`); they are run again after
interfaces change, not edited by hand.

A member that Chrome has on `Node` but this engine defines per subclass (`nodeType`, `parentNode`, `appendChild`...)
becomes a dispatcher on `Node.prototype` that calls the subclass's version. It finds that version through a private
symbol on the receiver's prototype, which caches the answer as an own property of each prototype it meets; prototypes
with a proxy in their chain (forms, selects) throw on private symbols and are walked instead. A dispatched call costs
about as much as a plain getter.

Top-level code runs once, into the [startup snapshot](#startup-snapshot). Code that must run per document registers
itself with `lh.docInit(fn)`; `__yhInit` runs those when a document starts.

Internal state stays out of sight: `23-shape.js` hides `this._name` fields behind accessors. An event's init dictionary
(the fields `new MouseEvent(...)` and the events made from input read) is chosen by its class, among the engine's own
classes noted when the document starts (`lh.noteEventClasses`), not the ones on `window` at the time: the web components
polyfill (ShadyDOM) puts wrappers at `window.Event`, `CustomEvent` and `MouseEvent`. The engine's own code reads an
element's inline style through `lh.inlineStyleOf`, not `el.style`, because a custom element may define a `style` of its
own.

Two paths a map runs hundreds of times per frame have shortcuts:

- `style.x = v` checks the value once per template: for `transform`, `z-index`, `left`/`top`..., a value whose numbers
  are already written as Chrome writes them takes the result its shape had (`longhandsOf`, `templateResults`).
- An image's `load` event finds its elements through an index by URL, rebuilt when images come or go. It takes the
  sources in one call (`lh.imageSources`) and resolves each text once per base URL.

### How `dom.js` gets into the library

`tools/embed-dom.ps1` writes `generated/dom_js.cpp` in the build folder: the files of `src/dom/` in name order, each
followed by a newline, as plain text in the program's constant data. Every character above U+007F is written as
`\uXXXX`, so the source is one byte per character and V8 reads it where it is
([external string](https://v8.github.io/api/head/classv8_1_1String_1_1ExternalOneByteStringResource.html)): all
isolates and processes share the pages of the program file. The escapes read the
same in strings, regular expressions, template literals and comments. The build runs the script whenever a file in
`YURBA_DOM_JS` (`CMakeLists.txt`) or the script itself changes; a new file in `src/dom/` belongs in that list.

### Shadow trees

Shadow trees are flattened into their hosts: a shadow child is a child of the host in the engine's tree, marked with
the scope of its root (`lh.shadowMark`), and scripts see the standard light and shadow trees through `lightParent` and
`lightChildren`. The engine gives a box only to the host's children that carry the shadow scope; a light child is shown
where a slot takes it (the script moves it into the slot element), and a text node keeps its mark through the pieces
it is split into. The nodes a slot was given are therefore its children that are light children of the host
(`assignedNodes()`), and `slotchange` is sent once after they changed.

Everything in `01-core.js` that inserts or removes a node on the engine's behalf goes through `insertInto` and
`removeFrom`, never through `node.insertBefore` or `node.removeChild`: pages replace those two methods on
`Node.prototype`, and a replacement that compares `parentNode` with `this` drops calls for shadow children, whose
parent node is the root while they are removed from the host.

## Script loading

Scripts wait for the network on the page thread, so the engine starts downloads early and compiles off the thread
where it can.

A module's source comes from `host::fetch`, a blocking wait on the page thread, so what matters is how many of them
wait one after another. A compiled module starts the downloads of its imports (`host::prefetch_script`), and
`preload_imports` (`jsb_v8.cpp`) loads a graph level by level before it is linked, so the wait is one download per
level. `import()` returns its promise, starts the download and loads the module in a microtask: several `import()`
calls in a row download together, and the module is never evaluated inside the call.

A classic script the host preloads arrives through `yurba::html::js::script_data` and `script_done` on the network thread. A page
that has a parser `<script src>` for that URL starts a V8 streaming compile on a worker (one per script, up to half the
cores but 2 to 6, below normal priority), so when the script runs only the end of the compile is left. The worker's
result is used only if the script's code is exactly those bytes. A script with a code cache entry is not streamed: once
its body has arrived the worker deserializes the cache (`StartConsumingCodeCacheOnBackground`), and the script thread
only finishes that. A later download of the same URL (a reload) replaces the finished body.

A fetched parser script goes to `lh.evalScript` as the response bytes, not as a JavaScript string: decoding a 10 MB
script with non-ASCII text into a string and encoding it back cost 26 ms.

## Natives

Natives are listed in one table, `native_table()` in `src/engine/js_engine.cpp` (`NATIVE("name", length,
n_function)`). Each is a static member of `engine::impl` taking `const args&` and returning a `jsb::value`, declared
in `js_engine_impl.h` and defined in the `js_engine_<area>.cpp` file of its area. The table is also the
external-reference list of the startup snapshot. JavaScript calls them as `lh.name(...)`. A Web API that needs the host
adds a virtual to `yurba::html::js::host` with a safe default and an engine method for the answer.

A native that fails as the DOM does throws with `cx.throw_dom(name, ...)`: a `DOMException` of that name, so a wrong
selector is a `SyntaxError` with code 12 and not a `TypeError`.

Element wrappers are made lazily and cached per element; an element and its wrapper keep each other alive only while
the element is in a live document or referenced from script. Wrappers are made from an `ObjectTemplate` per prototype
(`wrapper_class::create_from`), so a wrapper is born with its prototype and no JavaScript constructor runs.

### Native members

The members pages call in hot loops are native functions on the prototypes themselves: tree navigation (`parentNode`,
`parentElement`, `firstChild`, `lastChild`, `nextSibling`, `previousSibling`, the element-sibling and element-child
members), `nodeType`, `nodeName`, `textContent`, `id`, `className`, `getAttribute`, `document.createElement` and others.
`native_members()` in `js_engine_dom.cpp` is the full list: interface, member, kind, native, flags.
As JavaScript, each had three layers before it reached the engine (a conform dispatcher, a binding guard, an arity
wrapper): `el.parentNode` was 450 ns with the native under it 88 ns.

`30-fast.js` asks `lh.fastMember(row, index, name, length)` for each row of that list and puts the native in place of the
JavaScript function in the same property: the property keeps its place in Chrome's order and its flags, and the
function is a built-in with Chrome's name and `length`. A member that `27-conform.js` routes to a subclass stays
JavaScript; `lh.fastSkipped` lists those.

A native answers for an engine node in a plain light tree (no shadow host, slot or slotted node around it) and an
ordinary argument (`getAttribute` with an ASCII string; `createElement` with a name of `[a-zA-Z_:][a-zA-Z0-9:_.]*`,
which is never a custom element's). Anything else goes to the JavaScript function it replaced. The replaced functions
are in a table of the context (`__yhFastFallbacks`, read as the context starts) and each native has its index as its
data: a function as a native's data, made while the snapshot is built, would make the snapshot keep a copy of that
function and of its whole context.

The natives write the result straight into the call's return slot: a wrapper from its traced reference, a number or a
boolean as itself, an attribute's text from a cache of short strings (`string_cache`), so reading `id` makes no new
string. They take the current context only when they need it.

The members are ordinary API functions, not V8 Fast API calls: a fast call cannot return an object, V8 15 has no
fallback from a fast call to the slow one, and a `Signature` to check the receiver needs one template all wrappers are
made from. What is left of a call is V8's API call itself: about 10 ns, against 4 to 6 ns for Chrome's getters.

### Live lists

`childNodes`, `children`, `getElementsByTagName` and `getElementsByClassName` give objects with V8's indexed and named
interceptors (`js_engine_lists.cpp`). A list keeps the elements it found and the generation of the tree it found them in:
`child_generation` for children and tags, `dom_generation` for classes, which attributes change. An access compares the
generation and looks again when it differs. The wrappers of the elements are made as a script takes them, so
`list.length` and `list[0]` make none for the others.

A node's lists live as long as its wrapper: `node_data::lists` holds them, one per kind and name, so the same call gives
the same object. `listNodes()` in `01-core.js` finds the elements where the script sees another tree than the engine: the
children of a shadow host or a slot, elements named by `createElementNS()`, and lists with a query of their own
(`queryList()`).

An iteration (`for...of`, spread, `Array.from`) is live, as in Chrome: a loop that removes the nodes it visits skips every
other one. `dom.js` itself iterates over `childrenNow(node)`, an Array.

### Other single operations

- `matchMedia()` keeps parsed queries by their text, and the host's media features (which read the registry and system
  settings, about 100 µs) until the viewport or the document's media changes, or a second passes.
- `element.style`: the engine counts attribute writes (`attr_generations`): [0] the writes of any element's `style`
  attribute, [1] the writes of any attribute. `lh.styleGenerations()` gives a two-item `Uint32Array` over the counters,
  an external buffer made per document. A style object parses the attribute again only when [0] changed. The
  declaration methods and the Proxy's named properties run on the object behind the Proxy (`styleTargets`). Parsed
  values are cached in a map per property name. A write is one native call, `lh.setStyleAttr` (the attribute, the
  restyle and the new count). Each declaration keeps its text, and serializing tries only the shorthands its longhands
  are in.
- A declaration block is parsed as Chrome parses one (`mapOf`): a property written twice is where it was last written,
  a later normal value does not replace an `!important` one, and the `!important` declarations come after the others
  (`cssText = 'top: 1px; left: 3px; top: 2px'` reads back `left: 3px; top: 2px;`).
- `classList`: a write keeps the tokens it wrote as the cache, and a read uses it while counter [1] is unchanged.
  `lh.setAttribute` gets, sets and reports the change in one call.
- Strings from JavaScript: `context::to_string` copies a one-byte string of up to 256 characters with `WriteOneByte`
  and checks it is ASCII.
- Events: `new Event()` stores its state on a private symbol and defines its `isTrusted` getter natively
  (`lh.defineGetter`). The event path is one native call (`lh.eventPath`: the node, its parents and the document), null
  for anything with a shadow tree or a slot on the way, where the JavaScript walk stays. Without shadow roots, an event
  whose state fields script has not shadowed is dispatched by `dispatchFast`, which writes `target`, `currentTarget`
  and `eventPhase` to the state directly.
- With no shadow root made yet (`attachShadow()` counts them), insertion and removal skip the shadow checks.
  `appendChild()` and `insertBefore()` look for scripts and style sheets under the inserted node only when it has an
  element child (`lh.hasElementChild`). `document.querySelector('#id')` in a document without shadow roots is the id
  index (`lh.selectId`).
- `querySelectorAll()` asks only the elements that have the class of the selector's last compound. For selectors without
  pseudo-classes, `ancestor_memo` keeps which elements have a match of the left part at or above them:
  `[data-id="5"] .toggle` asks each ancestor once per query.
- `cloneNode()` copies in one native pass, with the values typed into fields, and copies a run of text pieces as one
  new piece (`make_piece`); Text nodes set through `data` and `textContent` are made the same way.

Against Chrome 158, single DOM operations take 1.5 to 7 times as long. What is left: the cost per element of
`createElement()` and `cloneNode()` (the element block, its constructor, the wrapper's template instance and `cppgc`
allocation), `dispatchEvent()` (the listener map and the calls; Chrome does it in C++), `style` writes (the Proxy's
`set` trap, parsing and serializing in JavaScript, the restyle queue), and insert and remove.

### Element memory and the collector

V8 sees only the small wrappers, and a wrapper outlives the scavenges, so dropped elements would die only in full
collections, hundreds of megabytes at a time. `report_dom_memory()` (from `wrap()` and at the end of a task) tells V8
the element bytes made since the last full collection (`cell_cache::made_bytes()`, every 1 MB) once they pass
max(64 MB, the bytes that stayed alive), with `AdjustAmountOfExternalAllocatedMemory`. A mark-compact prologue takes the
amount back, so V8's external limit does not grow with it; the call can collect at once, so the amount is stored before
it. A create loop is collected about every 115 ms. `YURBA_HTML_JS_DOM_MEMORY=0` turns it off; `YURBA_HTML_JS_DOM_BUDGET_MB` sets the 64.

A host can keep a batch of freed element blocks on its page thread (`cell_cache::set_limit`) and trim it back once a
loop stops reusing them (`cell_cache::reused()` unchanged for a second).

### Named properties of `document`

Chrome gives `document` an own property for each form, image, embed, object or frame with a name (and each object, or
image with a name, with an id): enumerable, configurable, listed by `Object.keys(document)` after `location` in the
order they were found, gone once the element is, read as data properties whose value is the element, and ignoring
writes. `jsb::runtime::define_document_item()` defines such a native data property (V8's `SetNativeDataProperty`: a
getter that asks the host hook `document_named`, a setter that drops the write), and `delete_own()` removes it. With no
interceptor on the object, V8 caches every other read on `document` as on any object.

`engine::impl::sync_document_items()` keeps the properties in step with the named-element index. The natives that
change the tree or an `id` or `name` attribute count the change (`tree_generation`); a guard (`items_sync`) syncs when
such a native returns, so the next statement sees the name, and `begin_task` and `run_parser_script` sync anything
left. A sync defines the new names in document order, and deletes names only when something could have removed one
(`doc_items_check`: a removal, an `innerHTML`, a changed id or name). `document.head` and `document.body` are one
native call each (`lh.sectionChild`).

### Geometry

`clientWidth`, `clientHeight`, `scrollLeft` and `scrollTop` call `lh.scrollInfo(el, true)`, which leaves out the walk
for the scrollable content size that only `scrollWidth` and `scrollHeight` need. An `IntersectionObserver` takes each
target's rectangle and its clipped part from one native, `lh.ioGeometry(target, root)`, into a shared `Float64Array`
whose tenth value says the target is in the document: it walks the ancestors up to the root once, in layout
coordinates, clipping by each box that clips its overflow (its padding box less the scrollbars), with each ancestor's
transform found on raw pointers. A target inside an `<svg>` has no box of its own and takes the JavaScript path, which
measures it from the drawing. Each of these lays the document out first when it changed.

`Range.getClientRects()` takes the rectangles of its text from `lh.rangeRects` (`document::range_rects`, which counts
text with `user-select: none` too, as Chrome does) and adds the border boxes of the elements the range holds whole
while it does not hold their parent. `getBoundingClientRect()` is the union of those that have an area.

## Startup snapshot

All of `dom.js` runs once into a V8 [startup snapshot](https://v8.dev/blog/custom-startup-snapshots)
(`prepare_snapshot`, `jsb::build_snapshot`); new engines start from it, then `__yhInit` runs the per-document
initialisers. Workers start from a second context in the same blob, made with `__yhWorker` set (`dom.js` takes other
branches in a worker): a worker starts in about 15 to 40 ms instead of 150 to 550 ms. The two contexts share one blob
because isolates made from two blobs broke V8's shared string table.

The blob is keyed by the DOM sources, the V8 flags and the link id of the module that links the library. Building it
takes about 600 ms and leaves 50 to 100 MB more in the process until it ends, so it is made with the program:
`<program>.snapshot.bin` next to the exe or DLL ([the snapshot file](02-building.md#the-snapshot-file)). `code_cache::map` maps
that file, and all processes share its pages. When it is missing, damaged or of another build, the first engine
builds the blob and the code cache keeps it. A blob made in each process would have its own read-only space checksum,
which makes V8 reject every cached script.

`dom.js` reads nothing of the machine or the user while the blob is made: such values are read in `lh.docInit`.

Each window's context costs about 2.3 MB of V8 heap, so `dom.js` keeps its functions small:

- a function whose `name` or `length` is redefined gets a map and a property table of its own (170 bytes).
  `lh.method(key, n, fn)` makes a method with the right name and length from the start, and an accessor takes its name
  from a computed key (`get ['on' + n]() {}`);
- tables that only start-up code reads (`T`, `STUBS`, `ORDER`) are dropped once read.

`YURBA_HTML_JS_HEAPSNAPSHOT` shows what a context holds.

## Memory

`trim_caches()` runs a memory-reducing GC (as Chrome's memory reducer) in isolates that went quiet after their load,
drops preloaded script bodies and sheets nobody took, and lets IndexedDB data nobody used for a while leave memory.
`engine::set_background(true)` makes V8 favour memory and shrink its heap, and drops the contexts prepared for iframes;
they are made again once the page is shown and idle. A media player paused for a while is asked
to release its decoder (`media_player::suspend`), and so is a silent one playing in a hidden page after 2 s.

## Frames and workers

The content of a `<template>` stays in the engine's tree, as the template's children, until a script asks for
`content`. Its iframes are inert: `window.length` and `window[i]` (`frame_at`) leave them out, and a host makes no
frames for them.

A worker runs on its own thread with its own isolate and its own `host` (from `host::worker_host(url)`), which may
outlive the page's host. Its document container comes from `set_worker_container_factory`, made on the worker's thread;
with a real one, `OffscreenCanvas` draws in workers, and a canvas moved there with `transferControlToOffscreen` sends
its frames back to the page's element. An `OffscreenCanvas` also takes `webgl` and `webgl2` contexts; a transferred
canvas's frame is read back at the end of each task that drew. `createImageBitmap(Blob)` in a worker decodes through
the container's `canvas_decode`.

Messages to workers and service workers go through a link that carries `MessagePort`s by number: every port in the
transfer list arrives in the event's `ports`, in transfer order, also one the message itself does not contain.

With `set_video_codecs`, each WebCodecs codec runs on a thread of its own. Frame pixels live natively in one store for
all pages and workers, so posting a `VideoFrame` to a worker passes only its id. A `VideoFrame` made with `visibleRect`
keeps its parent's pixels and coded size, as in Chrome; the rect is in coded pixels, even for a crop of a crop.
`copyTo()` and `allocationSize()` default to the rect, an encoder gets a copy of just the rect, and `drawImage()`
draws the rect at the display size. A frame made from bytes with a `visibleRect` keeps only those bytes. Rotation is
not applied when drawing.

## Storage, caches and policies

| Component | What | Persistence |
| --- | --- | --- |
| `web_storage` | `localStorage` (tab 0) and `sessionStorage` (per `host::tab_id()`), shared by all threads; 5 MB per origin | `web_storage::set_directory(dir)`; empty = memory only |
| `idb_store` | IndexedDB databases per origin, read from disk on first use; writes go to the files behind, on one thread, so transactions never wait for the disk; a generation number tells other tabs about changes | `idb_store::set_directory(dir)`; empty = memory only |
| `lock_store` | Named locks of an origin, shared or exclusive, granted in the order of the requests, for all threads: the scopes of IndexedDB transactions and `navigator.locks` | none: a document or worker that goes away releases its locks |
| `code_cache` | V8 bytecode for scripts, modules and the DOM files; the key hashes URL and source (XXH64), a checksum rejects damaged files; scripts under 4 KB are not cached, and a script is stored on its second sighting | `code_cache::set_directory(dir, max_bytes)`; `code_cache::clear()` |
| `cors` | The [Fetch standard](https://fetch.spec.whatwg.org/)'s same-origin and CORS checks for script requests | none |
| `csp` | [Content Security Policy Level 3](https://www.w3.org/TR/CSP3/) | from `host::content_security_policy()` |

**IndexedDB transactions.** A transaction takes its scope from `lock_store` when it is created: its object stores shared
(readonly) or exclusive (readwrite), and the database itself shared. An upgrade or `deleteDatabase()` takes the database
exclusively, and `open()` takes it shared while it reads the version. The answer carries the database's generation; a
document whose copy is older loads the database again before the first request runs. The commit writes the changed
stores with `write_if` and then releases the locks. Two transactions on different stores can commit at the same time:
the later one gets 0 from `write_if`, loads the other's stores and writes its own again. In the process that has the
table a free lock is granted inside the call; elsewhere a transaction costs one message each way, and its requests
none. An upgrade fires `versionchange` and `blocked` at the connections of its own document only, and does not wait for
connections to close.

## WebGL

`webgl.cpp` loads ANGLE (`libEGL.dll`, `libGLESv2.dll` next to the exe) on first use and makes contexts in WebGL
compatibility mode, so ANGLE validates calls and shaders. Without the DLLs, `getContext('webgl')` returns `null`.
ANGLE draws on the GPU that drives the main monitor; `YURBA_DISPLAY_GPU=low` picks the power-saving one, and
`YURBA_DISPLAY_GPU=high` leaves the choice to ANGLE.

ANGLE's Direct3D 11 renderer is shared by all contexts and breaks with contexts current on two threads, so one thread
at a time has GL: `make_current()` waits for the thread that has it. Engines release it after each task, and a thread
releases it before it ends (`webgl::release_current()`), because ANGLE does not free a context still current somewhere.

The simple methods are generated: the `SPEC` table at the top of `tools/webgl/gen.py`
(`'jsName(Type name, ...) -> ret = glName [draw]'`) becomes `src/webgl_gen.inc` and the generated part of
`src/dom/16-webgl.js` (between `// <generated>` and `// </generated>`) when `python tools\webgl\gen.py` runs. The
constants and the types of `getParameter` come from `tools/webgl/webgl-api.json`. Methods with special logic are
written by hand next to them.

## Media

| Feature | Windows API | File |
| --- | --- | --- |
| `<video>`, `<audio>`, Media Source | Media Foundation's media engine in frame server mode | `player.cpp` |
| WebCodecs video | Media Foundation transforms | `video_codecs.cpp` |
| Web Audio output, `decodeAudioData` | WASAPI, the source reader | `audio.cpp` |
| `getUserMedia` | Media Foundation, WASAPI | `capture.cpp` |
| `getDisplayMedia` | Windows Graphics Capture, GDI | `display_capture.cpp` |
| `MediaRecorder` | the sink writer | `recorder.cpp` |
| Speech synthesis | SAPI | `speech.cpp` |

Windows N has no Media Foundation until its Media Feature Pack is installed. The engine starts without media then: `canPlayType` returns `""`, `play()` rejects with `NotSupportedError`,
`decodeAudioData` with `EncodingError`, and cameras aren't listed. Web Audio, microphones and screen capture keep working.

Players decode on their own threads. A frame lands in a BGRA texture on YurbaDisplay's shared device, sized as the
video is drawn rather than as it was encoded (a canvas that reads it gets it whole); the renderer draws the texture
(`yurba::display::d2d::video_source`). Frames that come as pixels (a camera) are uploaded into such a texture.

The decoders have a Direct3D 11 device of their own on the shared device's adapter, made with the first player.
Starting a decoder allocates its surfaces for 100–200 ms while it holds its device; on the shared device that stopped
tiles and the compositor for as long. A frame goes into a shared texture with a keyed mutex on the decoder device, and
the shared device copies it from there.

A paused player of a plain source releases its engine, decoder and frame textures and keeps only its last frame at the
size it was drawn; a silent video in a hidden tab does the same while it plays. The next call that needs the engine
brings it back at the saved position, and the page sees no events of that.

WebCodecs uses Media Foundation's synchronous (software) transforms: H.264 is built into Windows, VP8 and VP9 need the
"VP9 Video Extensions" package.

## Unicode and `Intl` without ICU

V8 is built without ICU (tens of megabytes). A V8 change lets the embedder answer `\p{...}` property lookups and
identifier characters above U+FFFF (`v8_yb_set_unicode_property`); YurbaHTML-JS answers them from YurbaHTML's
`unicode::property`, and `String.prototype.normalize` is replaced with `unicode::normalize`.

`Intl` and time zones take their data from the ICU that Windows 10 1903 and later ships (`icu.dll`): `intl_icu.cpp`
and `time_zone.cpp`. Another V8 change takes local time offsets from it too, with each zone's history. Without
`icu.dll`, `04-intl.js` falls back to JavaScript that covers mostly en-US, and only UTC and fixed offsets work as time
zones.

`Temporal` (V8's own, in Rust, with its own time zone data) formats through this `Intl`: V8 without ICU gives
`toLocaleString` of a Temporal object as the ISO string, so `04-intl.js` replaces those methods and makes
`Intl.DateTimeFormat`'s `format`, `formatToParts` and `formatRange` take Temporal objects (and `22-platform.js` formats
`Duration` through `Intl.DurationFormat`). As in Chrome, each kind keeps only its own fields of the formatter's pattern,
plain kinds are formatted as wall time with no zone, `Instant` in the formatter's zone and `ZonedDateTime` in its own.
These are put in with `lh.docInit`, because V8 adds Temporal to each context after the snapshot is read.
`Temporal.Now` takes the zone from the host through a V8 change.

- ICU objects are made once per thread and kept by their options, so a new formatter or a `toLocaleString` call with
  options costs a lookup.
- `formatToParts` and the other parts methods get runs from the native (field, begin, end, flags): `formatted()` in
  `js_engine_script.cpp` picks each code unit's innermost field, and `fromRuns` in `04-intl.js` names and joins them.
- Dates: ICU 72 takes about 1.6 µs to format one. From a date formatter's third call, `intl_icu.cpp` formats Gregorian
  patterns itself: fields by arithmetic, month, weekday, era and AM/PM names from the formatter's own symbols, the zone
  offset kept until the zone's next transition (about 0.15 µs). A formatter takes this path only if it gave ICU's exact
  text and fields for 22 probe dates; zone names, day periods (`B`), week fields and non-Latin digits stay with ICU.
  `YURBA_HTML_JS_ICU_DATES=1` turns it off.
- `PluralRules` selects plain integers without formatting them first; locale tags are converted to ICU ids once per
  thread.

`TextDecoder` decodes UTF-8, UTF-16 and three single-byte encodings in JavaScript; every other encoding of the
[Encoding standard](https://encoding.spec.whatwg.org/) goes to the decoders the engine reads pages with
(`yurba::html::decode`).

## Identity

`navigator.userAgent`, the `navigator.userAgentData` brands, `navigator.vendor` and `platformVersion` present the
engine as Google Chrome on Windows. `host::user_agent()` gives the UA string (its default names Chrome 158);
`02-window.js` takes the major version from it and builds the brand list with Chrome's GREASE algorithm. The full
version in `userAgentData` is `chrome_full_version()` (`platform_version.cpp`: the installed Chrome 158's, else
`158.0.8127.107`) when its major matches, otherwise `<major>.0.0.0`. They must agree with the network layer's UA
string and `sec-ch-ua` header (YurbaHTML-Net).

`navigator.plugins`, `navigator.mimeTypes` and `navigator.pdfViewerEnabled` are empty and false unless
`host::pdf_viewer()` says the host shows PDF documents; then they hold the five plugins and two types the HTML standard
fixes.

## Environment variables

| Variable | Effect |
| --- | --- |
| `YURBA_HTML_SNAPSHOT=0` | No startup snapshot |
| `YURBA_HTML_JS_NO_WORKER_SNAPSHOT=1` | Workers run `dom.js` themselves instead of starting from the workers' context |
| `YURBA_HTML_JS_V8_FLAGS=<flags>` | V8 flags for the session; the snapshot is keyed by them |
| `YURBA_HTML_JS_NO_STREAMING` | No off-thread compile of classic scripts while they download |
| `YURBA_HTML_JS_NO_IDLE_GC` | No memory-reducing GC for idle isolates |
| `YURBA_HTML_JS_PREPARE_RUNTIME=0` | No runtime made ahead of a navigation |
| `YURBA_HTML_JS_SPARES=<n>` | Contexts a page prepares for its first iframes (default 2, 0: none); `YURBA_HTML_JS_SPARES_REFILL` makes them again when the page goes idle |
| `YURBA_HTML_JS_DOM_MEMORY=0`, `YURBA_HTML_JS_DOM_BUDGET_MB=<n>` | No element bytes reported to V8; the report threshold (64) |
| `YURBA_HTML_JS_ICU_DATES=1` | Every date formatted by ICU |
| `YURBA_HTML_JS_FULL_STACKS=1` | Keeps the frames of `dom.js` in stack traces (a V8 change hides them) |
| `YURBA_HTML_JS_MEM_ADJUST=<bytes>` | The calibration of `performance.memory` against Chrome's empty page |
| `YURBA_HTML_JS_INIT_SCRIPT=<file>` | Runs the file in every document before its scripts, as a page script |
| `YURBA_HTML_JS_INITLOG=<file>` | Snapshot build time and the DOM files' time per engine |
| `YURBA_HTML_JSPROF=1` | Script profile to stderr at exit (self and total time by function and file) |
| `YURBA_HTML_QUERYLOG=1` | Selector query times to stderr at exit, the top 30 selectors (`YURBA_HTML_QUERYLOG_ALL`: all) |
| `YURBA_HTML_JS_HEAPSNAPSHOT=<file>` | Heap snapshot of each isolate as its page goes, written over the one before; opens in Chrome DevTools (Memory) |
| `YURBA_HTML_JS_CPUPROF=<file>` | Sampling CPU profile of each isolate, appended as text: functions by self and total time; `YURBA_HTML_JS_CPUPROF_SECONDS=<s>` stops it after that long, `YURBA_HTML_JS_CPUPROF_SKIP=<s>` drops the first seconds, `YURBA_HTML_JS_CPUPROF_UNDER=<function>` counts only what runs under that function, `YURBA_HTML_JS_CPUPROF_TOP=<n>` lists n functions (60), `YURBA_HTML_JS_CPUPROF_SCRIPT=<text>` profiles only while a script whose URL has that text runs |
| `YURBA_BROWSER_MEMLOG=<file>` | Appends each isolate's heap and cage size when it is disposed |
| `YURBA_HTML_MEDIA_IDLE_MS=<ms>` | How long a paused player waits before it releases its decoder (default 15000) |
| `YURBA_HTML_NO_MEDIA_SUSPEND`, `YURBA_HTML_NO_BACKGROUND_VIDEO_SUSPEND` | Players keep their decoders while paused / while playing silently in a hidden tab |
| `YURBA_HTML_NO_MEDIA_FOUNDATION=1` | Runs as on Windows N: without Media Foundation and the audio thread's priority boost |
| `YURBA_HTML_VIDEO_SHARED_DEVICE=1` | Video decoders use the shared device instead of one of their own |
| `YURBA_FAKE_CAPTURE=1` | Fake cameras and microphones, as Chrome's `--use-fake-device-for-media-stream`: one camera (a moving square on dark green with a frame counter, 640x480 by default, up to 3840x2160 at 60 fps), two microphones (a 440 Hz tone); a screen capture draws the same picture at 1920x1080. Speakers stay real |
| `YURBA_DISPLAY_GPU=low` or `high` | The GPU WebGL draws on: the power-saving one, or ANGLE's choice |

Next: [Testing](05-testing.md).
