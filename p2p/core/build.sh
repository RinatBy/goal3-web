#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
out="${1:-$root/_p2p}"
mkdir -p "$out"
out=$(cd "$out" && pwd)
build=$(mktemp -d)
trap 'rm -rf -- "$build"' EXIT

revision=f0ea52190427b136a51da4490e49087fe2ca2abb
upstream="https://codeload.github.com/Tippek/libretro-fceumm-mod/tar.gz/$revision"
curl -fsSL --retry 2 "$upstream" -o "$build/source.tar.gz"
tar -xzf "$build/source.tar.gz" -C "$build" --strip-components=1

cd "$build"
emmake make -f Makefile.libretro -j2 platform=emscripten AR=emar TARGET=core.a \
  'CC=emcc -fno-common -Wno-error=implicit-function-declaration -Wno-error=int-conversion -sUSE_ZLIB=1'

emcc "$root/p2p/core/bridge.c" -I src/drivers/libretro/libretro-common/include \
  src/drivers/libretro/libretro-common/streams/memory_stream.c \
  src/drivers/libretro/libretro-common/compat/compat_snprintf.c \
  -Wl,--whole-archive core.a -Wl,--no-whole-archive -O2 --no-entry -sUSE_ZLIB=1 \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sALLOW_MEMORY_GROWTH=1 \
  -sEXPORTED_FUNCTIONS=_malloc,_free -sENVIRONMENT=web,node \
  -o "$out/goal3-core.mjs"

cp "$build/source.tar.gz" "$out/fceumm-mod-source.tar.gz"
cp Copying Authors "$out/"
cp "$root/p2p/core/bridge.c" "$root/p2p/core/build.sh" "$out/"
