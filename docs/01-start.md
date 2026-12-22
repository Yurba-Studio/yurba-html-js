# Getting started

## A whole host

A host implements the five methods the engine needs, runs the document's scripts, then drives the event loop on one
thread.

```cpp
#include <yurba/html/js/engine.h>

struct my_host : yurba::html::js::host
{
    yurba::html::js::fetch_response fetch(const yurba::html::js::fetch_request& r) override;   // synchronous fallback
    void console_message(yurba::html::js::console_level level, const std::string& text) override;
    void navigate(const std::string& url) override;
    void schedule(double delay_ms) override;      // call engine.run_tasks() after delay_ms
    void content_changed(bool layout) override;   // re-render (layout) or repaint
    void wake() override;                         // any thread: call run_tasks() soon
};

auto doc = yurba::html::document::parse(html, &container);   // tree only, no styles yet
my_host host;
yurba::html::js::engine js(doc, &host, "https://example.com/");
js.run_scripts();                                // parser-inserted scripts
doc->render(width);
js.document_loaded();                            // DOMContentLoaded, load

// the event loop, on the engine's thread:
double next = js.run_tasks();                    // ms until the next timer, -1 = none
if(js.has_animation_frames()) js.run_animation_frame();   // once per displayed frame
```

## The main pieces

- `yurba::html::js::engine` is the script environment of one document: `run_scripts`, `run_tasks`, input and lifecycle events.
- `yurba::html::js::host` is what the engine asks of the program: network, scheduling, repaints, dialogs, permissions, devices.
  Every method except the five above has a default (deny, nothing, in-memory cookies).
- `yurba::html::js::set_jit_enabled`, `prepare_snapshot` and `trim_caches` are process-wide setup and housekeeping.
- `yurba::html::js::web_storage`, `idb_store` and `code_cache` keep Web Storage, IndexedDB and bytecode; `lock_store` has
  the locks of IndexedDB transactions and `navigator.locks`.
- `yurba::html::js::jsb` is the thin V8 layer, usable for a program's own scripts.

Next: [Building](02-building.md), then the [API](03-api.md).
