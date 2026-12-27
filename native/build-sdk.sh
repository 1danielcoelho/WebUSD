#!/usr/bin/env bash
# Builds the static, single-threaded WebAssembly libraries the core links
# against (oneTBB and OpenUSD) into .deps/sdk. Slow the first time, and only
# needed again when a version, a patch or a flag below changes.
#
# Needs: git, python3, cmake 3.27+, ninja. Emscripten is fetched automatically.
set -euo pipefail

EMSDK_VERSION=5.0.7
ONETBB_TAG=v2021.12.0
OPENUSD_TAG=v26.11.1

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && (pwd -W 2>/dev/null || pwd))"
DEPS="$ROOT/.deps"
SDK="$DEPS/sdk"
PATCHES="$ROOT/native/patches"
mkdir -p "$DEPS"

fetch() { # url tag dir [patch]
    [ -d "$DEPS/$3/.git" ] && return
    git -c advice.detachedHead=false -c core.longpaths=true -c core.autocrlf=false \
        clone -q --depth 1 -b "$2" "$1" "$DEPS/$3"
    [ -z "${4:-}" ] || git -C "$DEPS/$3" apply "$PATCHES/$4"
}

fetch https://github.com/emscripten-core/emsdk "$EMSDK_VERSION" emsdk
fetch https://github.com/uxlfoundation/oneTBB "$ONETBB_TAG" oneTBB onetbb.patch
fetch https://github.com/PixarAnimationStudios/OpenUSD "$OPENUSD_TAG" OpenUSD openusd.patch

if [ ! -f "$DEPS/emsdk/.emscripten" ]; then
    PY="$(command -v python3 || command -v python)"
    "$PY" "$DEPS/emsdk/emsdk.py" install "$EMSDK_VERSION"
    "$PY" "$DEPS/emsdk/emsdk.py" activate "$EMSDK_VERSION"
fi

# No -pthread anywhere: threads need SharedArrayBuffer, which needs response
# headers that GitHub Pages cannot send.
FLAGS="--use-port=zlib -fwasm-exceptions -sSUPPORT_LONGJMP=wasm"
COMMON=(
    -G Ninja
    -DCMAKE_TOOLCHAIN_FILE="$DEPS/emsdk/upstream/emscripten/cmake/Modules/Platform/Emscripten.cmake"
    -DCMAKE_BUILD_TYPE=Release
    -DCMAKE_INSTALL_PREFIX="$SDK"
    -DCMAKE_PREFIX_PATH="$SDK"
    -DCMAKE_FIND_ROOT_PATH="$SDK"
    -DBUILD_SHARED_LIBS=OFF
    -DCMAKE_C_FLAGS="$FLAGS"
    -DCMAKE_CXX_FLAGS="$FLAGS"
)

if [ ! -f "$SDK/lib/libtbb.a" ]; then
    cmake -S "$DEPS/oneTBB" -B "$DEPS/build/oneTBB" "${COMMON[@]}" \
        -DTBB_TEST=OFF -DTBB_STRICT=OFF -DTBBMALLOC_BUILD=OFF \
        -DTBB_DISABLE_HWLOC_AUTOMATIC_SEARCH=ON -DEMSCRIPTEN_WITHOUT_PTHREAD=true
    cmake --build "$DEPS/build/oneTBB" --target install
fi

cmake -S "$DEPS/OpenUSD" -B "$DEPS/build/OpenUSD" "${COMMON[@]}" \
    -DPXR_FIND_TBB_IN_CONFIG=ON \
    -DTBB_DIR="$SDK/lib/cmake/TBB" \
    -DPXR_ENABLE_PYTHON_SUPPORT=OFF \
    -DPXR_BUILD_IMAGING=OFF \
    -DPXR_BUILD_USD_IMAGING=OFF \
    -DPXR_BUILD_USDVIEW=OFF \
    -DPXR_BUILD_USD_TOOLS=OFF \
    -DPXR_BUILD_USD_VALIDATION=OFF \
    -DPXR_BUILD_EXEC=OFF \
    -DPXR_BUILD_TESTS=OFF \
    -DPXR_BUILD_EXAMPLES=OFF \
    -DPXR_BUILD_TUTORIALS=OFF \
    -DPXR_ENABLE_MATERIALX_SUPPORT=OFF
cmake --build "$DEPS/build/OpenUSD" --target install

echo "SDK ready in $SDK"
