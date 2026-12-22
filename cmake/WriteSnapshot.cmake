# yurba_add_snapshot's command: PROGRAM [DLL] OUT. A failure is a warning, since the engine works without the file.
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

execute_process(COMMAND ${PROGRAM} ${_args} RESULT_VARIABLE _result TIMEOUT 120)
if(NOT _result EQUAL 0 OR NOT EXISTS ${OUT})
    file(REMOVE ${OUT})
    message(WARNING "no ${OUT} (${_result}): the first start makes the snapshot")
endif()
