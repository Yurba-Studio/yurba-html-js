# YurbaHTML-JS Documentation

- [Getting started](01-start.md): a host that runs a document's scripts and drives its event loop
- [Building](02-building.md): requirements, presets, `deps`, and using the library from another CMake project
- [API](03-api.md): `yurba::html::js::host`, `yurba::html::js::engine`, process-wide setup, faster loading, history, resource timing, Web
  Authentication, media, stored data in another process
- [Architecture](04-architecture.md): the source layout, the DOM in JavaScript and how it is embedded, script loading,
  natives, the startup snapshot, memory, frames and workers, storage, WebGL, media, Unicode and `Intl`, identity,
  environment variables
- [Testing](05-testing.md): the workspace checks and the engine's testing helpers
- [V8 and ANGLE](06-v8-and-angle.md): what `deps` holds, building V8 and ANGLE, the V8 changes, moving to a new V8
- [Third-party libraries](07-third-party.md): BoringSSL and simdutf, updating
