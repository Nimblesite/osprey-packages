#!/usr/bin/env bash
# [PACKAGE-RELEASED-OSPREY] Stage reviewed, digest-pinned registry packages with their original versions.
# Usage: stage-local-registry.sh <osprey-pkg> <output> [registry|sources] [pins]
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
client=$1
out=$2
layout=${3:-registry}
pins=${4:-$root/scripts/packages/osprey-release-pins.tsv}
case "$client" in /*) ;; *) client="$PWD/$client" ;; esac
case "$out" in /*) ;; *) out="$PWD/$out" ;; esac
case "$layout" in registry|sources) ;; *) echo "Unknown package layout: $layout" >&2; exit 2 ;; esac
[[ -x "$client" && -f "$pins" && ! -L "$out" && ! -L "$out.receipts" && ! -d "$out.receipts" ]] || { echo 'Invalid package staging inputs.' >&2; exit 2; }

mkdir -p "$(dirname "$out")"
lock="$out.stage-lock"
mkdir "$lock" || { echo "Another process is staging $out." >&2; exit 1; }
stage=''
cleanup() {
    if [[ -n "$stage" ]]; then
        if [[ -d "$stage/previous" && ! -e "$out" ]]; then mv "$stage/previous" "$out"; fi
        rm -rf -- "$stage"
    fi
    rmdir "$lock"
}
trap cleanup EXIT
stage=$(mktemp -d "$(dirname "$out")/.osprey-package-stage.XXXXXX")
mkdir "$stage/fetch" "$stage/tree"

while IFS=$'\t' read -r key version digest extra || [[ -n "$key$version$digest$extra" ]]; do
    [[ -n "$key" && "$key" != \#* ]] || continue
    if [[ -n "$extra" || ! "$key" =~ ^@osprey/[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ||
          ! "$version" =~ ^e([1-9][0-9]*)[.]r([1-9][0-9]*)$ ||
          ! "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]; then
        echo "Invalid released Osprey package pin: $key $version" >&2
        exit 1
    fi
    destination="${key#@osprey/}"
    if [[ "$layout" == registry ]]; then
        release_dir="${version#e}"
        destination="$key/${release_dir/.r/.}"
    fi
    if ! report=$(cd "$stage/fetch" && "$client" fetch "$digest" --registry https://packages-api.ospreylang.dev 2>&1); then
        echo "Failed to fetch $key $version ($digest): $report" >&2
        exit 1
    fi
    if ! grep -Fxq "fetched: $key@$version#$digest" <<< "$report"; then
        echo "Registry returned an unexpected identity for $key $version." >&2
        exit 1
    fi
    installed="$stage/fetch/.osprey/packages/$key/${digest#sha256:}"
    mkdir -p "$(dirname "$stage/tree/$destination")"
    mkdir "$stage/tree/$destination"
    cp -R "$installed/." "$stage/tree/$destination/"
    printf 'published %s %s %s\n' "$key" "$version" "$digest" >> "$stage/receipts"
done < "$pins"
[[ -s "$stage/receipts" ]] || { echo 'The approved package pin list is empty.' >&2; exit 1; }

if [[ -d "$out" ]]; then mv "$out" "$stage/previous"; fi
mv "$stage/tree" "$out"
mv "$stage/receipts" "$out.receipts"
