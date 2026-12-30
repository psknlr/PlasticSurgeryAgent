#!/bin/sh
# Compiles kernel.c to web/facefit/kernel.wasm; needs clang and wasm-ld 16 or later. The result is committed.
cd "$(dirname "$0")/../.." && clang --target=wasm32 -O3 -msimd128 -ffast-math -nostdlib -fno-builtin -Wl,--no-entry \
  -Wl,--export-dynamic -Wl,--import-memory -Wl,--strip-all -o web/facefit/kernel.wasm tools/kernel/kernel.c && chmod 644 web/facefit/kernel.wasm
