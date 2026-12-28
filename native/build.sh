#!/usr/bin/env bash
# Builds the core into native/dist:
#
#   webusd.js, webusd.wasm    what the page starts with
#   webusd.python.wasm        Python and USD's modules for it, for the console
#   python.zip                the part of them that is written in Python
#
# Run build-sdk.sh once before this.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && (pwd -W 2>/dev/null || pwd))"
DEPS="$ROOT/.deps"
SDK="$DEPS/sdk"
OUT="$ROOT/native/dist"
FLAGS="--use-port=zlib -fwasm-exceptions -sSUPPORT_LONGJMP=wasm"
PY=""
for name in python3.14 python3 python "${PYTHON:-}"; do
    [ -n "$name" ] && "$name" -c 'import sys; sys.exit(sys.version_info[:2] != (3, 14))' 2>/dev/null && PY="$name"
done
[ -n "$PY" ] || { echo "Python 3.14 is needed. Set PYTHON to where it is."; exit 1; }

cmake -S "$ROOT/native" -B "$DEPS/build/core" -G Ninja \
    -DCMAKE_TOOLCHAIN_FILE="$DEPS/emsdk/upstream/emscripten/cmake/Modules/Platform/Emscripten.cmake" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_PREFIX_PATH="$SDK" -DCMAKE_FIND_ROOT_PATH="$SDK" \
    -Dpxr_DIR="$SDK" -DTBB_DIR="$SDK/lib/cmake/TBB" -DPYTHON_DIR="$SDK/python" \
    -DCMAKE_C_FLAGS="$FLAGS" -DCMAKE_CXX_FLAGS="$FLAGS"
cmake --build "$DEPS/build/core"

mkdir -p "$OUT"
"$PY" "$ROOT/native/split.py" "$DEPS/build/core" "$DEPS/emsdk/upstream/bin" "$OUT" \
    "$SDK"/lib/python/pxr/*/_*.a "$SDK/python/lib/libpython3.14.a" \
    -- "$SDK"/lib/*.a "$DEPS"/build/core/CMakeFiles/webusd.dir/src/*.o
"$PY" "$ROOT/native/python/pack.py" "$SDK/python/lib/python3.14" "$SDK/lib/python" "$OUT/python.zip"
cp "$DEPS/build/core/webusd.js" "$OUT/"
