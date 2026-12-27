#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
opus="$here/../thirdparty/opus"
llvm="${LLVM:-$(dirname "$(command -v clang)")}"
out="$here/../wasm"
objects="$(mktemp -d)"
trap 'rm -r "$objects"' EXIT
mkdir -p "$out"

sources() {
  awk -v name="$1" '$1 == name && $2 ~ /^[+]?=$/ {on = 1; $1 = $2 = ""} on {last = !/\\$/; gsub(/\\/, ""); print; if (last) on = 0}' "$opus/$2" | tr -s ' \t' '\n' | grep '\.c$'
}

flags=(--target=wasm32 -O3 -msimd128 -mbulk-memory -fno-builtin-printf -fvisibility=hidden -ffp-contract=off -w
  -isystem "$here/libc" -I"$here/../thirdparty/minimp3" -I"$opus" -I"$opus/include" -I"$opus/celt" -I"$opus/silk" -I"$opus/silk/float"
  -DOPUS_BUILD -DVAR_ARRAYS -DHAVE_LRINT -DHAVE_LRINTF -DNDEBUG -DPACKAGE_VERSION='"1.6.1"')

{
  sources OPUS_SOURCES opus_sources.mk
  sources OPUS_SOURCES_FLOAT opus_sources.mk
  sources CELT_SOURCES celt_sources.mk
  sources SILK_SOURCES silk_sources.mk
  sources SILK_SOURCES_FLOAT silk_sources.mk
} | grep -vE 'multistream|projection|mapping_matrix' > "$objects/list"

while read -r file; do
  printf '%s\0' "$file"
done < "$objects/list" | xargs -0 -P 5 -I{} bash -c 'cc="$1"; file="$2"; root="$3"; to="$4"; shift 4; "$cc" "$@" -c "$root/$file" -o "$to/$(tr / _ <<< "$file").o"' _ "$llvm/clang" {} "$opus" "$objects" "${flags[@]}"
"$llvm/clang" "${flags[@]}" -c "$here/core.c" -o "$objects/core.o"
"$llvm/clang" "${flags[@]}" -c "$here/lzma.c" -o "$objects/lzma.o"
"$llvm/clang" "${flags[@]}" -fno-builtin -c "$here/libc/libc.c" -o "$objects/libc.o"
wasm-ld --no-entry --gc-sections --strip-all --export-memory --initial-memory=4194304 -z stack-size=1048576 -o "$out/voice.wasm" "$objects"/*.o
ls -l "$out/voice.wasm"
