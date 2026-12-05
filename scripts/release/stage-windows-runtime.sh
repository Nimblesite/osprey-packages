#!/usr/bin/env bash
# Stage the UCRT64 DLLs this PE executable imports [PACKAGE-HOSTED-RELEASE].
set -euo pipefail
stage=${1:?usage: stage-windows-runtime.sh STAGE UCRT64 SYSTEM32}
ucrt=${2:?missing UCRT64 prefix}
system=${3:?missing Windows system directory}
[[ -d "$stage" && -d "$ucrt/bin" && -d "$system" ]]

imports() {
  llvm-objdump --private-headers "$1" | awk '/DLL Name:/ { print $3 }'
}

stage_imports() {
  local file=$1 dependency dll license names
  names=$(imports "$file")
  while IFS= read -r dependency; do
    [[ -n "$dependency" ]] || continue
    dll=$(printf '%s' "$dependency" | tr '[:upper:]' '[:lower:]')
    [[ "$dll" =~ ^[a-z0-9][a-z0-9._-]*[.]dll$ ]] || return 1
    case "$dll" in
      api-ms-win-*.dll|ext-ms-win-*.dll) continue ;;
      libcrypto-*-x64.dll|libssl-*-x64.dll) license=openssl/LICENSE ;;
      libwinpthread-1.dll) license=libwinpthread/COPYING ;;
      *) [[ -f "$system/$dependency" ]] && continue
         echo "Unknown runtime import $dependency in ${file##*/}" >&2
         return 1 ;;
    esac
    [[ -f "$stage/$dll" ]] && continue
    mkdir -p "$stage/licenses/${license%/*}"
    cp "$ucrt/share/licenses/$license" "$stage/licenses/$license"
    cp "$ucrt/bin/$dll" "$stage/$dll"
    stage_imports "$stage/$dll"
  done <<< "$names"
}

stage_imports "$stage/osprey-pkg.exe"
