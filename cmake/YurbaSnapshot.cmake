# yurba_add_snapshot(<target>): makes <program>.snapshot.bin next to the target's exe or DLL after each link: the
# engine's start state, which the first start makes itself without the file (~0.6 s of work in the background).
#   an exe calls yurba::html::js::answer_snapshot_switch() first in main
#   a DLL exports  extern "C" int yurba_write_snapshot(const wchar_t* file)  over yurba::html::js::write_snapshot
include_guard(GLOBAL)

set(YURBA_SNAPSHOT_SCRIPT ${CMAKE_CURRENT_LIST_DIR}/WriteSnapshot.cmake CACHE INTERNAL "")

function(yurba_add_snapshot target)
    if(YURBA_PRESET MATCHES "memcheck|fuzzer")
        return()
    endif()
    set(_out $<TARGET_FILE_DIR:${target}>/$<TARGET_FILE_BASE_NAME:${target}>.snapshot.bin)
    get_target_property(_type ${target} TYPE)
    if(_type STREQUAL EXECUTABLE)
        set(_run -DPROGRAM=$<TARGET_FILE:${target}>)
    else()
        set(_run -DPROGRAM=$<TARGET_FILE:yurba-snapshot> -DDLL=$<TARGET_FILE:${target}>)
    endif()
    add_custom_command(TARGET ${target} POST_BUILD
        COMMAND ${CMAKE_COMMAND} ${_run} -DOUT=${_out} -P ${YURBA_SNAPSHOT_SCRIPT}
        COMMENT "Making the snapshot of ${target}"
        VERBATIM)
endfunction()
