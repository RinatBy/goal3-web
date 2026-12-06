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
source="libretro-fceumm-mod-$revision"
tar -xzf "$build/source.tar.gz" -C "$build"
patch --batch --ignore-whitespace -d "$build/$source" -p1 <<'PATCH'
--- a/src/ppu.c
+++ b/src/ppu.c
@@ -1880 +1880,3 @@
-	RefreshLine(256+16);
+	/* Draw the entire scanline without advancing the CPU. */
+	const int end = wss + 16;
+	RefreshLine(end);
@@ -1888 +1890 @@
-	CheckSpriteHit(256+16);
+	CheckSpriteHit(end);
@@ -1951,8 +1953,2 @@
-	if((wss>256))
-	{
-	if (lasttile > 66) lasttile = 66; //mod: 256+ widht
-	}
-	else
-	{
-	if (lasttile > 34) lasttile = 34;
-	}
+	const int endtile = (wss + 16) >> 3;
+	if (lasttile > endtile) lasttile = endtile;
@@ -1983,6 +1979,6 @@
-		FCEU_dwmemset(Pline, tem, numtiles * 8);
-
-
-		P += numtiles * 8;
-
-		Pline = P;
+		/* The first two tiles only prime the background fetch pipeline. */
+		const int visible_tiles = lasttile - (firsttile < 2 ? 2 : firsttile);
+		if (visible_tiles > 0) {
+			FCEU_dwmemset(P, tem, visible_tiles * 8);
+			Pline = P + visible_tiles * 8;
+		}
PATCH
patch --batch -d "$build/$source" -p1 <<'PATCH'
--- a/src/ppu.c
+++ b/src/ppu.c
@@ -3330,1 +3330,1 @@
-	{ PPU, 0x4, "PPUR" },
+	{ PPU, sizeof PPU, "PPUR" },
@@ -3340,1 +3340,1 @@
-	{ &PPUSPL, 1, "PSPL" },
+	{ &PPUSPL, sizeof PPUSPL, "PSPL" },
@@ -3355,1 +3355,4 @@
 	{ &PPUGenLatch, 1, "PGEN" },
+	{ &PPUGenLatch2, 1, "PGE2" },
+	{ &PPUGenLatch3, 1, "PGE3" },
+	{ UPALRAM, sizeof UPALRAM, "UPAL" },
PATCH
tar -czf "$out/fceumm-mod-source.tar.gz" -C "$build" "$source"

cd "$build/$source"
emmake make -f Makefile.libretro -j2 platform=emscripten AR=emar TARGET=core.a \
  'CC=emcc -fno-common -Wno-error=implicit-function-declaration -Wno-error=int-conversion -sUSE_ZLIB=1'

emcc "$root/p2p/core/bridge.c" -I src -I src/drivers/libretro/libretro-common/include \
  src/drivers/libretro/libretro-common/streams/memory_stream.c \
  src/drivers/libretro/libretro-common/compat/compat_snprintf.c \
  -Wl,--whole-archive core.a -Wl,--no-whole-archive -O2 --no-entry -sUSE_ZLIB=1 \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sALLOW_MEMORY_GROWTH=1 \
  -sEXPORTED_FUNCTIONS=_malloc,_free -sENVIRONMENT=web,node \
  -o "$out/goal3-core.mjs"

cp Copying Authors "$out/"
cp "$root/p2p/core/bridge.c" "$root/p2p/core/build.sh" "$out/"
