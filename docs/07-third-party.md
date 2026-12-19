# Third-party libraries

Sources in `third_party/`, with their licences. The CMake targets are in `CMakeLists.txt`.

| Folder | Library | Version | Target | Used for |
| --- | --- | --- | --- | --- |
| `boringssl` | [BoringSSL](https://boringssl.googlesource.com/boringssl/) | API 45 | `ssl`, `crypto` | Web Crypto, storage file names, CSP hashes; TLS in YurbaHTML-Net |
| `simdutf` | [simdutf](https://github.com/simdutf/simdutf) | 7.7.0 | header only | `btoa`, `atob`, the `TextDecoder` check, UTF-8 to UTF-16 |

Its assembly is built with NASM from `deps/nasm`. `third_party/boringssl/YURBA-SOURCE.txt` names the commit and what was
removed.

## Local changes

- BoringSSL `crypto/rand/windows.cc`: `RtlGenRandom` on Windows 7 and 8.1, which have no `ProcessPrng`.

V8 and ANGLE come prebuilt from `deps`: [V8 and ANGLE](06-v8-and-angle.md).

simdutf's code is linked from `v8_monolith.lib`, which has it built in; `third_party/simdutf` holds only its header,
which must be the version V8 was built with (a new V8 brings a new header).

## Updating

Replace the folder with the new release, delete what is not built, carry the `Yurba:` changes over, build and run the
[tests](05-testing.md).
