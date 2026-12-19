# V8 and ANGLE

YurbaHTML-JS links [V8](https://v8.dev/) as one static library, `v8_monolith.lib`. WebGL loads
[ANGLE](https://chromium.googlesource.com/angle/angle) at run time: `libEGL.dll` and `libGLESv2.dll` next to the exe.
Both are built with Google's tools (GN, Ninja, clang from
[depot_tools](https://commondatastorage.googleapis.com/chrome-infra-docs/flat/depot_tools/docs/html/depot_tools_tutorial.html))
and put into `deps` next to the projects:

```
<workspace>\
  YurbaHTML\  YurbaHTML-JS\  ...
  deps\v8\include\                              V8 headers
  deps\v8\out\<variant>\obj\v8_monolith.lib     the library; next to it gen\include\v8-gn.h and args.gn
  deps\angle\                                   libEGL.dll, libGLESv2.dll, LICENSE, vulkan-headers\
  deps\icu\                                     Unicode data and test files (from the V8 sources)
```

A `deps` folder copied from another machine needs no build. `YurbaHTML/tools/deps/fetch-deps.ps1` downloads the
prebuilt libraries from a YurbaHTML release, and `YurbaHTML/tools/deps/pack-deps.ps1` packs a `deps` built here for a
new release.

## Requirements

| Name | Version | Where |
| --- | --- | --- |
| Visual Studio | 2026 with "Desktop development with C++", MSVC v145 for x64 and x86 | https://visualstudio.microsoft.com/ |
| Windows 11 SDK | 10.0.26100.0 exactly (the V8 changes target it), with Debugging Tools for Windows | the Visual Studio Installer |
| Git for Windows | any recent | https://git-scm.com/install/ |
| Python 3 | any recent, with "Add python.exe to PATH" | https://www.python.org/downloads/ |
| Disk space | about 10 GB for the V8 sources and depot_tools, a few GB per built variant, a few GB for ANGLE | `deps` itself is about 1.2 GB |

- Visual Studio outside `C:\Program Files\Microsoft Visual Studio\18\Community` is found through the environment
  variable `vs2026_install`.
- Debugging Tools for Windows come from the same SDK (Control Panel → Programs and Features → Windows Software
  Development Kit → Change → Debugging Tools for Windows); V8's build scripts stop without them.
- Git: turn off line-ending conversion before fetching, as Chromium recommends:
  ```bat
  git config --global core.autocrlf false
  git config --global core.filemode false
  ```
- Python runs `finish-lib.ps1`'s generator; Google's scripts bring their own Python.

Run the scripts from a normal `cmd` in the `YurbaHTML-JS` folder; they set up their own environment
(`tools\v8\env.cmd`). Sources, depot_tools and every cache (Python, CIPD, temp files) go into two work folders next to
the projects:

```
<workspace>\
  v8build\      depot_tools\ and v8\ (sources; builds in v8\out\<variant>)
  anglebuild\   angle\ (sources; build in angle\out\Release)
```

`YURBA_V8BUILD` and `YURBA_ANGLEBUILD` move them. Once the results are exported to `deps`, the work folders can be
deleted (rebuilding then means fetching again).

## Building V8

__1. Fetch the sources__ (once; from half an hour to hours):

```bat
tools\v8\fetch.cmd
```

It clones depot_tools, fetches V8 with its dependencies without git history, checks out V8 15.6.75.8 (Chrome 156
stable, revision `4b33f15d4d172248a95629d6aa9917b20a79ad76`, `tools\v8\sync.cmd`) and copies the V8 changes over the
sources (`tools\v8\apply-patches.ps1`). It ends with `FETCH_DONE`; after a broken download, running it again resumes.

`sync.cmd` ends with `tools\v8\trim.sh` (Git Bash), which can be run again at any time and leaves working trees, the
patched files and `out` alone:

- every git repository in the checkout is cut to its checked-out commit (refs dropped, `gc`): on 15.6.75.8 the git
  data went from about 5.5 GB to under 0.4 GB;
- the Rust toolchain (for Temporal) loses its debug symbols (`*.pdb`, 1.3 GB), the downloaded archive (0.4 GB) and its
  IDE and lint tools; `rustc` and the standard library stay;
- the CIPD download cache goes.

__2. Build the variants__ (about an hour each):

```bat
tools\v8\build.cmd x64.release
tools\v8\build.cmd x64.lite
tools\v8\build.cmd x86.lite
```

| Variant | What | Presets |
| --- | --- | --- |
| `x64.release` | 64-bit, JIT and WebAssembly | `x64-release`, `x64-debug`, `x64-memcheck`, `x64-fuzzer`, `x64-ltcg` |
| `x64.lite` | 64-bit, no JIT, no WebAssembly: about 10 MB smaller, slower on heavy scripts | `x64-lite` |
| `x86.lite` | 32-bit, no JIT | `x86-lite` |

The second argument is the number of parallel compiles (default 8; each takes 1 to 2 GB, so 4 to 6 with 16 GB of RAM):
`tools\v8\build.cmd x64.release 4`. Running it again rebuilds only what changed. It ends with `BUILD_DONE`.

`build.cmd` copies `tools\v8\args\<variant>.gn` to `out\<variant>\args.gn`, runs `gn gen` and Ninja for
`v8_monolith`, then `finish-lib.ps1`. The [GN arguments](https://v8.dev/docs/build-gn) of every variant:

- one monolithic library (`v8_monolithic`), no external startup data, no ICU (`v8_enable_i18n_support = false`);
- clang with MSVC's C++ standard library (`use_custom_libcxx = false`), and so no sandbox (`v8_enable_sandbox = false`:
  it needs Chromium's hardened libc++);
- the DLL CRT ([`/MD`](https://learn.microsoft.com/en-us/cpp/build/reference/md-mt-ld-use-run-time-library)), like the
  programs that link V8 (a change in `build/config/win/BUILD.gn`);
- PartitionAlloc does not replace `malloc` (`use_allocator_shim = false`, `use_partition_alloc_as_malloc = false`):
  the DLL CRT's `malloc` cannot be replaced statically, and the embedder has its own;
- Temporal on (`v8_enable_temporal_support = true`), as Chrome 158 ships it; about 1.1 MB;
- no ETW, system instrumentation or runtime call stats; `symbol_level = 1`;
- the lite variants add `v8_enable_lite_mode = true`.

V8's C++ is always built for speed: a size-optimised build was 7 MB smaller, but pages were ready about 20% later.

`finish-lib.ps1` makes the library linkable by plain MSVC. It adds `__cdecl` entry points for the cppgc functions clang
compiled with `preserve_most` (`msvc_shims\gen.py`), leaves PartitionAlloc's allocator shim objects out, and merges in
what Ninja leaves out of the monolithic library: Temporal's Rust code (`temporal_rs` with ICU4X and its time zone
data, as `.rlib` files), the Rust standard library built into `out\<variant>\local_rustc_sysroot`, and clang's
`clang_rt.builtins` (it prints `rust: N libraries`). Ninja's own library is kept as `v8_monolith.full.lib`. A program
that links the library also needs `ntdll.lib`, `userenv.lib`, `bcrypt.lib` and `synchronization.lib`, which
`jsb_v8.cpp` asks for.

__3. Export to `deps`__

```bat
powershell -ExecutionPolicy Bypass -File tools\export-deps.ps1
```

It copies the headers, the built variants, the licences and the Unicode files from `v8build\v8\third_party\icu`.
Variants that were not built are skipped; `-Variants x64.release` exports one. Once exported, the build folders of
`x64.lite` and `x86.lite` (2 to 3 GB of objects and symbols each) are removed, so the next build of such a variant is a
full one; `out\x64.release` stays for incremental rebuilds, and `-KeepBuild` keeps the others too.

__4. Check__: build the projects and run the workspace's full check ([Testing](05-testing.md)).

## Building ANGLE

ANGLE uses the depot_tools from `v8build`. Without a V8 build, fetch only depot_tools:

```bat
git clone https://chromium.googlesource.com/chromium/tools/depot_tools.git ..\v8build\depot_tools
```

Then:

```bat
tools\angle\fetch.cmd
tools\angle\build.cmd
powershell -ExecutionPolicy Bypass -File tools\export-deps.ps1
```

- `fetch.cmd` clones ANGLE at revision `e5913a587ddb3e4798a697bfbec4a2883adf4181` and its dependencies, without the
  Vulkan and test ones (`tools\angle\gclient.txt`).
- `build.cmd` builds `libEGL.dll` and `libGLESv2.dll` with only the Direct3D 11 back end, x64 only
  (`tools\angle\args.gn`). The argument is the number of compiles (default 8).
- `export-deps.ps1` puts the DLLs, the licence and the Vulkan headers into `deps\angle`.

Everything except WebGL works without these DLLs. ANGLE's BSD licence ships next to them.

## Troubleshooting

- **`the patches are for V8 15.6.75.8, the checkout is ...`**: the sources are at another version. Run
  `tools\v8\sync.cmd`, then `powershell -ExecutionPolicy Bypass -File tools\v8\apply-patches.ps1`.
- **`sync.cmd` reverted the V8 changes**: a sync always does; run `apply-patches.ps1` after it.
- **GN complains about the Windows SDK or Visual Studio**: check SDK 10.0.26100.0 with Debugging Tools and
  `vs2026_install`.
- **`python` not found in `finish-lib.ps1`**: install Python 3 with "Add python.exe to PATH" and open a new console.
- **The compiler runs out of memory**: lower the parallel compiles (the second argument of `build.cmd`).
- **CMake does not find V8**: check that `deps\v8\out\<variant>\obj\v8_monolith.lib` exists for the preset's variant;
  `-DYURBA_V8_DIR=...` points to another `deps\v8`.

## The V8 changes

Whole replacement files in `tools\v8\patches`, copied over the sources by `apply-patches.ps1` (which checks the V8
version). The changes inside are marked `YurbaBrowser:` or `local:`.

- `src/regexp/regexp-parser.cc`: `\p{...}` without ICU; the embedder answers property lookups
  (`v8_yb_set_unicode_property`; YurbaHTML-JS takes them from YurbaHTML's `unicode.h`).
- `src/strings/char-predicates.h`: identifier characters above U+FFFF. Without ICU V8 rejects every non-BMP code point
  in identifiers, so minified code with unquoted astral keys (`{𝒶:"ascr"}` from the `he` entity table) is a syntax
  error. Above U+FFFF it asks `v8_yb_is_identifier_char` (defined in `regexp-parser.cc`), which reads `ID_Start` and
  `ID_Continue` through the same embedder hook as `\p{...}`.
- `src/objects/js-temporal-objects.cc`: `Temporal.Now`'s time zone without ICU. V8 then always says UTC; here it asks
  the embedder (`v8_yb_set_time_zone`; YurbaHTML-JS gives the host's `time_zone()`, the zone `Intl.DateTimeFormat`
  has), so `Temporal.Now.timeZoneId()` and `zonedDateTimeISO()` are the local ones, as in Chrome.
- `src/base/platform/platform-win32.cc`, `src/date/date.cc`: local time offsets from the ICU Windows ships (`icu.dll`),
  with each zone's history, as Chrome's V8 has them from its own ICU.
- `src/execution/isolate.cc`: frames of `dom.js` do not show in stack traces and do not count against
  `Error.stackTraceLimit`, as Blink's C++ frames do not (`YURBA_HTML_JS_FULL_STACKS=1` keeps them).
- `src/objects/map.h`, `map-inl.h`, `src/torque/implementation-visitor.cc`, `src/base/functional/bind-internal.h`:
  building with MSVC's standard library.
- `build/vs_toolchain.py`, `build/toolchain/win/setup_toolchain.py`, `build/config/win/BUILD.gn`: the installed Windows
  SDK 10.0.26100.0; the SDK debuggers for x86 are optional. `BUILD.gn` also builds with the DLL CRT on desktop Windows,
  and builds x64 with `-mcx16`: without it each heap field load of V8 became a call into the MSVC STL's `<atomic>`.

## Moving to a new V8 version

Set the new revision in `tools/v8/sync.cmd` (best the one in stable Chrome), run `fetch.cmd` with a new work folder,
carry the marked changes over into `tools/v8/patches`, and set the version in `apply-patches.ps1`. Then build the three
variants (about 3 hours), export them to `deps` (`tools/export-deps.ps1`) and run the workspace's full check
(`YurbaBrowser/tools/scripts/check.sh --full`).
