cmake_minimum_required(VERSION 3.27)
project(webusd LANGUAGES C CXX)
set(CMAKE_CXX_USE_RESPONSE_FILE_FOR_LIBRARIES ON)
set(CMAKE_NINJA_FORCE_RESPONSE_FILE ON)

find_package(pxr REQUIRED CONFIG)

add_executable(webusd
    src/main.cpp
    src/resolver.cpp
    src/inspect.cpp
    src/edit.cpp
    src/place.cpp
    src/transform.cpp
    src/prims.cpp
    src/history.cpp
    src/scene.cpp
    src/mesh.cpp
)
target_compile_features(webusd PRIVATE cxx_std_20)
target_compile_options(webusd PRIVATE -O2 -Wno-deprecated-declarations)

# Every library is linked whole. USD registers types and file formats from
# static initializers, which the linker would otherwise drop as unused.
set(LIBS arch tf gf js trace work plug vt ts ar kind sdf sdr pcp usd usdGeom usdVol
    usdMedia usdShade usdShaders usdLux usdHydra usdLod usdPhysics usdProc usdProfiles
    usdRender usdRi usdSemantics usdSkel usdUI usdUtils)
foreach(lib ${LIBS})
    # Each library asks to embed its own resources, one flag per file. That
    # overflows the Windows command line, so the folder is embedded once below.
    set_target_properties(${lib} PROPERTIES INTERFACE_LINK_OPTIONS "")
    list(APPEND WHOLE "$<LINK_LIBRARY:WHOLE_ARCHIVE,${lib}>")
endforeach()
target_link_libraries(webusd PRIVATE ${WHOLE} TBB::tbb)

target_link_options(webusd PRIVATE
    -O2
    --bind
    --no-entry
    -sMODULARIZE=1
    -sEXPORT_ES6=1
    -sEXPORT_NAME=createWebUSD
    -sENVIRONMENT=web,worker,node
    -sALLOW_MEMORY_GROWTH=1
    -sMAXIMUM_MEMORY=4GB
    -sSTACK_SIZE=4MB
    -sFORCE_FILESYSTEM=1
    -sEXPORTED_RUNTIME_METHODS=FS,getExceptionMessage,decrementExceptionRefcount
    "SHELL:--embed-file ${pxr_DIR}/lib/usd@/usd"
    "SHELL:--embed-file ${CMAKE_CURRENT_SOURCE_DIR}/resources/plugInfo.json@/usd/webusd/resources/plugInfo.json"
)
