# Building

YurbaHTML-JS is three static libraries, built with CMake and Ninja:

| Target | Header | What it has |
| --- | --- | --- |
| `yurba-html-js` | `yurba/html/js/engine.h`, `jsb.h`, `jsb_v8.h`, `web_storage.h`, `idb_store.h`, `lock_store.h`, `code_cache.h`, `cors.h`, `csp.h`, `eme.h`, `webgl.h`, `media.h` | The engine, the host interface, the V8 layer, storage, policies, media |
| `ssl`, `crypto` | `third_party/boringssl/include` | [BoringSSL](https://boringssl.googlesource.com/boringssl/) commit `a0035907` (2026-11-26), API version 45: Web Crypto, storage file names, CSP hashes, TLS in YurbaHTML-Net |

`yurba-html-js` brings `crypto`, YurbaHTML's `zlib` (the embedded DOM files, `CompressionStream`), YurbaHTML and YurbaDisplay's `yurba-display-d2d` with it, and links
`v8_monolith.lib` by name from `jsb_v8.cpp` (`#pragma comment(lib)`), together with `ntdll`, `userenv`, `bcrypt`,
`synchronization`, `winmm`, `dbghelp` and `advapi32`; the media sources pull in the Media Foundation libraries, `sapi`,
`avrt`, `dwmapi` and `strmiids` the same way. The target gives programs `/DELAYLOAD` for the Media Foundation DLLs and
`avrt.dll`: Windows N comes without them. A program linked without CMake passes `/DELAYLOAD:mf.dll`,
`/DELAYLOAD:mfplat.dll`, `/DELAYLOAD:mfreadwrite.dll` and `/DELAYLOAD:avrt.dll` with `delayimp.lib` itself.

## Requirements

| Name | Version | Where |
| --- | --- | --- |
| Visual Studio | 2026 with "Desktop development with C++" (MSVC v145; CMake and Ninja come with it) | https://visualstudio.microsoft.com/ |
| CMake | 3.28+ | with Visual Studio |
| YurbaHTML | the workspace's | the sibling folder `..\YurbaHTML`, or downloaded (below) |
| YurbaDisplay | the workspace's | the sibling folder `..\YurbaDisplay`, or downloaded: the shared Direct3D 11 device |
| [V8](https://v8.dev/) | 15.6.75.8 | `deps\v8` next to the projects |
| [ANGLE](https://chromium.googlesource.com/angle/angle) | revision `e5913a58` | `deps\angle`; only WebGL needs it, at run time |

`deps` sits next to the projects:

```
<workspace>\
  YurbaHTML\  YurbaHTML-JS\  ...
  deps\v8\  deps\angle\
```

Without `deps`, the configure step downloads the V8 headers and the preset's variant from the YurbaHTML release named in
`YurbaHTML/tools/deps/deps.json`;
`YurbaHTML/tools/deps/fetch-deps.ps1` does the same by hand. Building `deps` from source: [V8 and ANGLE](06-v8-and-angle.md).

## Building from source

```
cmake --preset x64-release
cmake --build --preset x64-release
```

Run it from a "Developer PowerShell for VS 2026" of the architecture you build (x64, or x86 for `x86-lite`).
`..\YurbaHTML\cmake\cmake-build.ps1 -Preset x64-release,x86-lite`, run from this folder in a normal PowerShell, sets up
the right environment for each preset and builds them in turn. The output is `build\<preset>\yurba-html-js.lib`,
`ssl.lib`, `crypto.lib` and `build\<preset>\YurbaHTML-JSConfig.cmake`.

| Preset | What it is | V8 variant |
| --- | --- | --- |
| `x64-release` | Release, V8 with the JIT and WebAssembly | `x64.release` |
| `x64-lite` | Release, V8 lite (jitless, no WebAssembly) | `x64.lite` |
| `x86-lite` | Win32 Release, V8 lite | `x86.lite` |
| `x64-debug` | Debug code with the release CRT | `x64.release` |
| `x64-memcheck` | [AddressSanitizer](https://learn.microsoft.com/en-us/cpp/sanitizers/asan) | `x64.release` |
| `x64-fuzzer` | AddressSanitizer with libFuzzer coverage | `x64.release` |
| `x64-ltcg` | Release with link-time code generation | `x64.release` |

Every preset uses the DLL release CRT ([`/MD`](https://learn.microsoft.com/en-us/cpp/build/reference/md-mt-ld-use-run-time-library),
in Debug too), because `v8_monolith.lib` is built with it and `_ITERATOR_DEBUG_LEVEL` 0. A program that links the
library must use the same CRT; `YurbaHTML-JSConfig.cmake` lists the CRT DLLs to put next to the exe
(`YURBA_CRT_DLLS`).

| CMake variable | Default | Meaning |
| --- | --- | --- |
| `YURBA_JS_ENGINE` | `v8` (`v8lite` in the lite presets) | Which V8 variant is linked: `out\<cpu>.release` or `out\<cpu>.lite` |
| `YURBA_V8_DIR` | `deps\v8` next to the projects | The folder with `include\` and `out\<variant>\` |
| `YURBA_V8_OUT` | from `YURBA_JS_ENGINE` | A specific out folder with `obj\v8_monolith.lib` |
| `YURBA_GIT_BASE` | empty | Where YurbaHTML and `deps` are downloaded from when they are missing |

The library is built as C++23.

## Using it from another CMake project

A project in the same workspace that includes `YurbaHTML/cmake/YurbaCommon.cmake` takes it with
`yurba_require(YurbaHTML-JS)`, which configures and builds `YurbaHTML-JS\build\<preset>` when needed. Or link a build
made with a preset:

```cmake
find_package(YurbaHTML-JS CONFIG REQUIRED PATHS path/to/YurbaHTML-JS/build/x64-release NO_DEFAULT_PATH)
target_link_libraries(my_app PRIVATE yurba-html-js)
```

The V8 include folders, `V8_GN_HEADER` and `/Zc:__cplusplus` are `PUBLIC` on `yurba-html-js`, because `jsb.h` is a
public header: link the target and the flags come with it.

## The snapshot file

`<program>.snapshot.bin` (about 5 MB) next to an exe or DLL with the library is the engine's
[startup snapshot](04-architecture.md#startup-snapshot). With it the first start of a new build skips about 600 ms of
work and the memory that work leaves. The file belongs to one build of the program: ship the two together. The engine
checks it and works without it.

`yurba_add_snapshot(<target>)` (`cmake/YurbaSnapshot.cmake`, defined by `find_package` and `yurba_require`) makes it
after each link:

| Target | What it needs |
| --- | --- |
| an exe | `yurba::html::js::answer_snapshot_switch()` first in `main`: the build runs the exe with `--write-snapshot=<file>`, and the call writes the file and ends the process |
| a DLL | an exported `extern "C" int yurba_write_snapshot(const wchar_t* file)` that returns `yurba::html::js::write_snapshot(file)`; `yurba-snapshot.exe` (`tools/snapshot`) loads the DLL and calls it |

A program that sets its own V8 flags (`YURBA_HTML_JS_V8_FLAGS`) or turns the JIT off makes a snapshot of its own. The
`x64-memcheck` and `x64-fuzzer` presets make no file. An error in the engine's scripts stops the build at this step.

Next: [API](03-api.md).
