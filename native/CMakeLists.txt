cmake_minimum_required(VERSION 3.27)
project(webusd LANGUAGES C CXX)
set(CMAKE_CXX_USE_RESPONSE_FILE_FOR_LIBRARIES ON)
set(CMAKE_NINJA_FORCE_RESPONSE_FILE ON)

set(PYTHON_DIR "" CACHE PATH "Folder with include/python3.14 and lib/libpython3.14.a")
find_package(pxr REQUIRED CONFIG)

# It asks for the types of functions, which came with garbage collection.
set_source_files_properties(src/python_call.c PROPERTIES COMPILE_OPTIONS -mgc)
add_executable(webusd
    src/main.cpp
    src/resolver.cpp
    src/inspect.cpp
    src/loading.cpp
    src/edit.cpp
    src/meta.cpp
    src/text.cpp
    src/place.cpp
    src/sublayers.cpp
    src/extract.cpp
    src/copy.cpp
    src/send.cpp
    src/check.cpp
    src/schemas.cpp
    src/stats.cpp
    src/transform.cpp
    src/prims.cpp
    src/python.cpp
    src/python_call.c
    src/python_modules.c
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
    usdRender usdRi usdSemantics usdSkel usdUI usdUtils usdValidation usdGeomValidators usdLuxValidators
    usdMediaValidators usdPhysicsValidators usdShadeValidators usdSkelValidators usdUtilsValidators)
foreach(lib ${LIBS})
    # Each library asks to embed its own resources, one flag per file. That
    # overflows the Windows command line, so the folder is embedded once below.
    set_target_properties(${lib} PROPERTIES INTERFACE_LINK_OPTIONS "")
    list(APPEND WHOLE "$<LINK_LIBRARY:WHOLE_ARCHIVE,${lib}>")
endforeach()
# The `pxr` modules, which python.cpp registers.
file(GLOB MODULES "${pxr_DIR}/lib/python/pxr/*/_*.a")
target_include_directories(webusd SYSTEM PRIVATE "${PYTHON_DIR}/include/python3.14")
target_link_libraries(webusd PRIVATE ${MODULES} ${WHOLE} TBB::tbb "${PYTHON_DIR}/lib/libpython3.14.a")

# Optimizing merges functions that happen to be the same, so split.py does that afterwards.
target_link_options(webusd PRIVATE
    -O1
    --bind
    --no-entry
    --profiling-funcs
    -sMODULARIZE=1
    -sEXPORT_ES6=1
    -sEXPORT_NAME=createWebUSD
    -sENVIRONMENT=web,worker,node
    -sALLOW_MEMORY_GROWTH=1
    -sMAXIMUM_MEMORY=4GB
    -sSTACK_SIZE=4MB
    -sFORCE_FILESYSTEM=1
    -sJSPI=1
    # So that every layer is watched from the start. See history.cpp.
    -Wl,--wrap=_ZN35pxrInternal_v0_26_11__pxrReserved__27SdfSimpleLayerStateDelegate3NewEv
    -sALLOW_TABLE_GROWTH=1
    -sEXPORTED_FUNCTIONS=__PyRuntime
    -sEXPORTED_RUNTIME_METHODS=FS,getExceptionMessage,decrementExceptionRefcount
    "SHELL:--embed-file ${pxr_DIR}/lib/usd@/usd"
    "SHELL:--embed-file ${CMAKE_CURRENT_SOURCE_DIR}/resources/plugInfo.json@/usd/webusd/resources/plugInfo.json"
)

# The same without Python. Only tells split.py which functions the page needs right away.
get_target_property(sources webusd SOURCES)
list(TRANSFORM sources REPLACE "src/python.cpp" "src/python_none.cpp")
get_target_property(options webusd LINK_OPTIONS)
add_executable(plain ${sources})
target_compile_features(plain PRIVATE cxx_std_20)
target_compile_options(plain PRIVATE -O2 -Wno-deprecated-declarations)
target_include_directories(plain SYSTEM PRIVATE "${PYTHON_DIR}/include/python3.14")
target_link_libraries(plain PRIVATE ${WHOLE} TBB::tbb "${PYTHON_DIR}/lib/libpython3.14.a")
target_link_options(plain PRIVATE ${options})
