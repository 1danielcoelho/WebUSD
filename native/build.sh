#!/usr/bin/env bash
# Builds the core (webusd.js and webusd.wasm) into native/dist.
# Run build-sdk.sh once before this.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && (pwd -W 2>/dev/null || pwd))"
DEPS="$ROOT/.deps"
FLAGS="--use-port=zlib -fwasm-exceptions -sSUPPORT_LONGJMP=wasm"

cmake -S "$ROOT/native" -B "$DEPS/build/core" -G Ninja \
    -DCMAKE_TOOLCHAIN_FILE="$DEPS/emsdk/upstream/emscripten/cmake/Modules/Platform/Emscripten.cmake" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_PREFIX_PATH="$DEPS/sdk" -DCMAKE_FIND_ROOT_PATH="$DEPS/sdk" \
    -Dpxr_DIR="$DEPS/sdk" -DTBB_DIR="$DEPS/sdk/lib/cmake/TBB" \
    -DCMAKE_C_FLAGS="$FLAGS" -DCMAKE_CXX_FLAGS="$FLAGS"
cmake --build "$DEPS/build/core"

mkdir -p "$ROOT/native/dist"
cp "$DEPS/build/core/webusd.js" "$DEPS/build/core/webusd.wasm" "$ROOT/native/dist/"
