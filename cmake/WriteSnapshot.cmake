# yurba_add_snapshot's command: PROGRAM [DLL] OUT. An error in the engine's scripts stops the build. Any
# other failure is a warning, since the engine works without the file.
file(REMOVE ${OUT})

# they change the snapshot, and the file must fit a program run without them
foreach(_name YURBA_HTML_JS_V8_FLAGS YURBA_HTML_SNAPSHOT YURBA_HTML_JS_NO_WORKER_SNAPSHOT)
    unset(ENV{${_name}})
endforeach()

if(DLL)
    set(_args ${DLL} ${OUT})
else()
    set(_args --write-snapshot=${OUT})
endif()

execute_process(COMMAND ${PROGRAM} ${_args} RESULT_VARIABLE _result ERROR_VARIABLE _errors TIMEOUT 120)
if(_errors MATCHES "snapshot: ([^\n]+)")
    file(REMOVE ${OUT})
    message(FATAL_ERROR "the engine's scripts failed: ${CMAKE_MATCH_1}")
endif()

if(NOT _result EQUAL 0 OR NOT EXISTS ${OUT})
    file(REMOVE ${OUT})
    message(WARNING "no ${OUT} (${_result}): the first start makes the snapshot")
endif()
