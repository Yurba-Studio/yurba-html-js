# YurbaHTML-JS

JavaScript for YurbaHTML documents on V8: the DOM and the Web APIs as a static library

[Documentation](docs/index.md) ⋅ [Getting started](docs/01-start.md) ⋅ [Building](docs/02-building.md) ⋅ [API](docs/03-api.md)

```cpp
#include <yurba/html/js/engine.h>

auto doc = yurba::html::document::parse(html, &container);
my_host host;                                   // a yurba::html::js::host: fetch, console, navigate, schedule, content_changed
yurba::html::js::engine js(doc, &host, "https://example.com/");
js.run_scripts();
doc->render(width);
js.document_loaded();                           // DOMContentLoaded, load
// then js.run_tasks() whenever host.schedule() asks
```

## What it has

- **The DOM**: nodes, elements, events, selectors, mutation observers, shadow trees and slots, `style` and CSSOM with
  values written back as Chrome writes them, `getComputedStyle` from the cascade, Selection, Range, editing commands,
  XPath, geometry (`DOMMatrix`), the SVG DOM.
- **Web APIs**: timers, `fetch` and XHR, WebSocket, streams and compression streams, dedicated and shared workers,
  `localStorage`, IndexedDB, `BroadcastChannel`, Web Crypto (BoringSSL), Canvas 2D and `OffscreenCanvas`,
  WebGL 1 and 2 on [ANGLE](https://chromium.googlesource.com/angle/angle), WebRTC through a pluggable engine, Web
  Authentication through the host, `FontFace`, drag and drop, history, resource timing.
- **Media on Windows**: `<video>` and `<audio>` with Media Source Extensions and Clear Key EME on Media Foundation,
  camera, microphone and screen capture, `MediaRecorder`, WebCodecs, Web Audio output on WASAPI, speech synthesis on
  SAPI; video frames are textures on YurbaDisplay's shared Direct3D 11 device.
- **Chrome's shape**: every member on the prototype Chrome has it on, with Chrome's `length`, flags and property order;
  stubs for the interfaces Chrome has and this engine lacks; `navigator` and `userAgentData` as Google Chrome on
  Windows.
- **Unicode and `Intl` without ICU in V8**: `\p{...}`, astral identifiers and `normalize` from YurbaHTML's Unicode
  tables; `Intl`, time zones and `Temporal` formatting from the ICU Windows ships (`icu.dll`).
- **Speed**: a V8 startup snapshot of the DOM for pages and workers, a bytecode cache, streaming compiles of
  preloaded scripts, module graphs loaded level by level, native functions for the hottest DOM members, a page's
  runtime made ahead of its navigation.
- **Hosting**: one `yurba::html::js::host` interface for network, scheduling, dialogs, permissions and devices, with safe
  defaults; backends to keep stored data in another process; virtual time for deterministic tests.

A program links the `yurba-html-js` target, which brings BoringSSL (`ssl`, `crypto`), `zlib`, YurbaHTML, YurbaDisplay's
`yurba-display-d2d` and V8's `v8_monolith.lib`. WebGL
also needs ANGLE's `libEGL.dll` and `libGLESv2.dll` next to the exe.

## Build and test

```
cmake --preset x64-release
cmake --build --preset x64-release
```
