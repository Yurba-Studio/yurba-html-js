cmake_minimum_required(VERSION 3.28)
project(YurbaHTML-JS LANGUAGES C CXX)
if(NOT COMMAND yurba_require)
    if(EXISTS ${CMAKE_CURRENT_SOURCE_DIR}/../YurbaHTML/cmake/YurbaCommon.cmake)
        include(${CMAKE_CURRENT_SOURCE_DIR}/../YurbaHTML/cmake/YurbaCommon.cmake)
    else()
        set(YURBA_GIT_BASE https://github.com/Yurba-Studio CACHE STRING "Where the Yurba projects not in YURBA_WORKSPACE are downloaded from")
        set(YURBA_GIT_TAG main CACHE STRING "The branch or tag of a downloaded Yurba project whose yurba_require names no TAG")
        include(FetchContent)
        FetchContent_Declare(YurbaHTML GIT_REPOSITORY ${YURBA_GIT_BASE}/yurba-html.git GIT_TAG ${YURBA_GIT_TAG}
            GIT_SHALLOW TRUE SOURCE_SUBDIR _none)
        FetchContent_MakeAvailable(YurbaHTML)
        include(${yurbahtml_SOURCE_DIR}/cmake/YurbaCommon.cmake)
    endif()
endif()
yurba_require(YurbaHTML)
yurba_require(YurbaDisplay)

# V8 comes from deps (tools/export-deps.ps1); jsb_v8.cpp links it by name
set(_yurba_v8_deps ${YURBA_WORKSPACE}/deps/v8)
set(YURBA_V8_DIR ${_yurba_v8_deps} CACHE PATH "V8: include\\ and out\\<variant>\\ (default: deps\\v8 next to the projects)")
if((NOT EXISTS ${YURBA_V8_DIR}/include/v8.h OR YURBA_V8_DIR MATCHES "/v8build/") AND EXISTS ${_yurba_v8_deps}/include/v8.h)
    # a build configured with V8 from its work folder (v8build) moves to deps
    set(YURBA_V8_DIR ${_yurba_v8_deps} CACHE PATH "V8: include\\ and out\\<variant>\\ (default: deps\\v8 next to the projects)" FORCE)
endif()
if(YURBA_JS_ENGINE STREQUAL v8lite)
    set(_yurba_v8_out ${YURBA_V8_DIR}/out/${YURBA_CPU}.lite)
else()
    set(_yurba_v8_out ${YURBA_V8_DIR}/out/${YURBA_CPU}.release)
endif()
set(YURBA_V8_OUT ${_yurba_v8_out} CACHE PATH "The V8 out folder with obj\\v8_monolith.lib (empty: from YURBA_JS_ENGINE)")
# a build configured with the dropped size variant (out\<cpu>.size) takes the one above
if(YURBA_V8_OUT STREQUAL "" OR NOT EXISTS ${YURBA_V8_OUT}/obj/v8_monolith.lib OR NOT YURBA_V8_OUT MATCHES "^${YURBA_V8_DIR}/"
   OR YURBA_V8_OUT MATCHES "\\.size$")
    set(YURBA_V8_OUT ${_yurba_v8_out} CACHE PATH "The V8 out folder with obj\\v8_monolith.lib (empty: from YURBA_JS_ENGINE)" FORCE)
endif()
if((NOT EXISTS ${YURBA_V8_OUT}/obj/v8_monolith.lib OR NOT EXISTS ${YURBA_V8_DIR}/include/v8.h)
   AND "${YURBA_V8_DIR}" STREQUAL "${_yurba_v8_deps}")
    get_filename_component(_yurba_v8_variant ${YURBA_V8_OUT} NAME)
    yurba_fetch_deps(v8-headers v8-${_yurba_v8_variant})
endif()
if(NOT EXISTS ${YURBA_V8_OUT}/obj/v8_monolith.lib)
    message(FATAL_ERROR "V8 is not there: ${YURBA_V8_OUT}/obj/v8_monolith.lib. Download it with "
        "YurbaHTML/tools/deps/fetch-deps.ps1 (or pass -DYURBA_GIT_BASE=https://github.com/<owner>), or build it "
        "(YurbaHTML-JS/docs/06-v8-and-angle.md: tools/v8, then tools/export-deps.ps1).")
endif()

set(YURBA_DOM_JS
    src/dom/01-core.js
    src/dom/02-window.js
    src/dom/03-canvas.js
    src/dom/04-intl.js
    src/dom/05-crypto.js
    src/dom/06-worker.js
    src/dom/07-media.js
    src/dom/08-devtools.js
    src/dom/09-tags.js
    src/dom/10-idb.js
    src/dom/11-audio.js
    src/dom/12-capture.js
    src/dom/13-editing.js
    src/dom/14-files-dnd.js
    src/dom/15-speech.js
    src/dom/16-webgl.js
    src/dom/17-webcodecs.js
    src/dom/17-webrtc.js
    src/dom/18-geometry.js
    src/dom/19-svg.js
    src/dom/20-reflect.js
    src/dom/21-css-values.js
    src/dom/21-cssom.js
    src/dom/22-computed.js
    src/dom/22-platform.js
    src/dom/22-webauthn.js
    src/dom/23-shape.js
    src/dom/24-savepage.js
    src/dom/24-xpath.js
    src/dom/25-embed.js
    src/dom/26-native.js
    src/dom/27-conform.js
    src/dom/28-stubs.js
    src/dom/29-order.js
    src/dom/30-fast.js)
set(YURBA_DOM_JS_CPP ${CMAKE_CURRENT_BINARY_DIR}/generated/dom_js.cpp)
add_custom_command(
    OUTPUT ${YURBA_DOM_JS_CPP}
    COMMAND powershell -NoProfile -ExecutionPolicy Bypass -File ${CMAKE_CURRENT_SOURCE_DIR}/tools/embed-dom.ps1
        -OutFile ${YURBA_DOM_JS_CPP}
    DEPENDS ${YURBA_DOM_JS} tools/embed-dom.ps1
    WORKING_DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}
    COMMENT "Embedding src/dom/*.js"
    VERBATIM)

add_library(yurba-html-js STATIC
    src/engine/js_engine.cpp
    src/engine/js_engine_runtime.cpp
    src/engine/js_engine_net.cpp
    src/engine/js_engine_media.cpp
    src/engine/js_engine_dom.cpp
    src/engine/js_engine_layout.cpp
    src/engine/js_engine_lists.cpp
    src/engine/js_engine_canvas.cpp
    src/engine/js_engine_page.cpp
    src/engine/js_engine_computed.cpp
    src/engine/js_engine_window.cpp
    src/engine/js_engine_script.cpp
    src/js_crypto.cpp
    src/code_cache.cpp
    src/snapshot_switch.cpp
    src/web_storage.cpp
    src/idb_store.cpp
    src/lock_store.cpp
    src/time_zone.cpp
    src/platform_version.cpp
    src/jsb_v8.cpp
    src/web_audio.cpp
    src/eme.cpp
    src/webgl.cpp
    src/intl_icu.cpp
    src/device_input.cpp
    src/media/media_dlls.cpp
    src/media/player.cpp
    src/media/video_codecs.cpp
    src/media/audio.cpp
    src/media/capture.cpp
    src/media/display_capture.cpp
    src/media/recorder.cpp
    src/media/speech.cpp
    ${YURBA_DOM_JS_CPP}
)
string(REPLACE "\\" "/" _yurba_v8_lib "${YURBA_V8_OUT}/obj/v8_monolith.lib")
target_include_directories(yurba-html-js PUBLIC include ${YURBA_V8_DIR}/include ${YURBA_V8_OUT}/gen/include PRIVATE
    src third_party/simdutf)
target_compile_definitions(yurba-html-js PUBLIC V8_GN_HEADER PRIVATE
    _CRT_SECURE_NO_WARNINGS NOMINMAX _WIN32_WINNT=0x0A00 WINVER=0x0A00 _USE_MATH_DEFINES
    YURBA_HTML_JS_V8
    $<$<STREQUAL:${YURBA_JS_ENGINE},v8lite>:YURBA_HTML_JS_V8_LITE>)
# the V8 headers check __cplusplus, which MSVC keeps at 199711 without it
target_compile_options(yurba-html-js PUBLIC $<$<COMPILE_LANGUAGE:CXX>:/Zc:__cplusplus>)
# media: Media Foundation and the shared Direct3D 11 device
target_link_libraries(yurba-html-js PUBLIC yurba-html zlib yurba-display-draw PRIVATE crypto ada)
# jsb_v8.cpp links v8_monolith.lib by name (#pragma comment(lib)) from this folder
target_link_directories(yurba-html-js PUBLIC ${YURBA_V8_OUT}/obj)

# Windows N has no Media Foundation: every program with the engine loads it on demand (media_dll() in src/media). The linker
# warns about a DLL the program doesn't use (LNK4199).
set(_yurba_media_dlls mf.dll mfplat.dll mfreadwrite.dll avrt.dll)
list(TRANSFORM _yurba_media_dlls PREPEND /DELAYLOAD:)
target_link_options(yurba-html-js INTERFACE ${_yurba_media_dlls} /ignore:4199)
target_link_libraries(yurba-html-js INTERFACE delayimp)

# linked via #pragma comment(lib), so tell Ninja to relink when it changes
set_property(TARGET yurba-html-js APPEND PROPERTY INTERFACE_LINK_DEPENDS ${_yurba_v8_lib})
yurba_standard(yurba-html-js 23 NO_C11)

# yurba_add_snapshot, also for the projects using this one
add_executable(yurba-snapshot tools/snapshot/snapshot.cpp)
target_link_options(yurba-snapshot PRIVATE /STACK:8388608)
yurba_standard(yurba-snapshot 23)
include(${CMAKE_CURRENT_SOURCE_DIR}/cmake/YurbaSnapshot.cmake)
set_property(GLOBAL APPEND PROPERTY YURBA_REQUIRED_CONFIGS ${CMAKE_CURRENT_SOURCE_DIR}/cmake/YurbaSnapshot.cmake)

# BoringSSL, Chrome's own library: Web Crypto here, TLS in YurbaHTML-Net (its handshake can be Chrome's, which bot
# checks compare with the browser the User-Agent names). Its assembly needs NASM (deps/nasm); without it BoringSSL
# falls back to slower C.
set(BUILD_TESTING OFF)
if(NOT CMAKE_ASM_NASM_COMPILER AND NOT EXISTS ${YURBA_WORKSPACE}/deps/nasm/nasm.exe)
    yurba_fetch_deps(nasm)
endif()
if(NOT CMAKE_ASM_NASM_COMPILER AND EXISTS ${YURBA_WORKSPACE}/deps/nasm/nasm.exe)
    set(CMAKE_ASM_NASM_COMPILER ${YURBA_WORKSPACE}/deps/nasm/nasm.exe)
endif()
if(NOT CMAKE_ASM_NASM_COMPILER)
    message(STATUS "YurbaHTML-JS: no NASM, BoringSSL builds without assembly")
    set(OPENSSL_NO_ASM ON)
endif()
add_subdirectory(third_party/boringssl EXCLUDE_FROM_ALL SYSTEM)
# its own build turns warnings into errors; a newer compiler's new warning shouldn't stop ours
foreach(t crypto ssl)
    target_compile_options(${t} PRIVATE $<$<COMPILE_LANGUAGE:C,CXX>:/WX->)
endforeach()
# Threads::Threads is nothing on Windows and unknown to the projects importing these libraries
set_property(TARGET crypto PROPERTY INTERFACE_LINK_LIBRARIES ws2_32)
# exported under the names they have here, so the projects importing them link `ssl` and `crypto` too
set_target_properties(crypto PROPERTIES EXPORT_NAME crypto)
set_target_properties(ssl PROPERTIES EXPORT_NAME ssl)

yurba_export(yurba-html-js yurba-snapshot ssl crypto)
