#!/usr/bin/env bash
# [PACKAGE-HOSTED-RELEASE] A local cache marker cannot vouch for modified inputs.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
cp -R "${1:-$root/target/osprey}" "$work/installed"
verify() { "$root/scripts/osprey-toolchain.sh" --verify-only "$work/installed"; }
verify
runtime="$work/installed/libfiber_runtime_arc.a"
mv "$runtime" "$work/original"
printf 'changed' > "$runtime"
if verify; then echo "Accepted changed runtime" >&2; exit 1; fi
mv "$work/original" "$runtime"
touch "$work/installed/unreviewed.osp"
if verify; then echo "Accepted extra package source" >&2; exit 1; fi
rm "$work/installed/unreviewed.osp"
ln -s "$runtime" "$work/installed/runtime-link"
if verify; then echo "Accepted unexpected link" >&2; exit 1; fi
rm "$work/installed/runtime-link"
verify
