#!/usr/bin/env bash
# Lays the released Osprey toolchain at `tag` (bump it with its digests below) into <dir> (default target/osprey)
# [REPO-SPLIT]: the compiler and its runtime archives from the release, then the @osprey packages, the
# native host entry and the browser WASI shim from the tag's source archive, every download verified by
# SHA-256 and the laid tree by its digest. packages/<name> is each src/osprey/packages project whose
# [package] is @osprey/<name>. To bump: set tag, source_commit and the archive digests, then run with
# OSPREY_PLATFORM=<platform> for each platform; a wrong tree digest prints the one to pin.
# Usage: scripts/osprey-toolchain.sh [dir]
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
dir=${1:-$here/target/osprey}
tag=v0.35.0
source_commit=378249172c06c9508d16766ea808a2a658f7b3c5
source_sha=f10c82cb4a513d1f2a42c1507e12a91bcf41c27a3b9e97cf0f39db05a44517f3
if [[ ${1:-} == --source-commit ]]; then echo "$source_commit"; exit 0; fi
case "${OSPREY_PLATFORM:-$(uname -s)-$(uname -m)}" in
    Darwin-arm64 | darwin-arm64) platform=darwin-arm64 ;;
    Linux-x86_64 | linux-x64) platform=linux-x64 ;;
    MINGW*-x86_64 | MSYS*-x86_64 | win32-x64) platform=win32-x64 ;;
    *) echo "osprey-toolchain: no Osprey release for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
case "$tag-$platform" in
    v0.35.0-darwin-arm64) sha=0f7b6251a343b50b434a54ab9bca558dd6b2cb60763d7cd0d1d6aa5859e0e3dd; tree=31994970d7b83e8b151d52e108af8858f772ae9ddfe69c59a3d63080e53184a7 ;;
    v0.35.0-linux-x64) sha=ede870df5e4460d42cb9652db32d90c665ad3770117283cbee0a052c401cbe3f; tree=3216f8f554b33bfa0c388354a460ca3d60c3ae9644f8fa21b32cf4fcd908bdc3 ;;
    v0.35.0-win32-x64) sha=7d8e0aca074351591323d937aef6ae387f64486920ca21a4366631d641bebccc; tree=b822b7a0b6a9df1b2af87c720d0eeaffd149684ed9b38a66c9a169b1a48510b9 ;;
    *) echo "osprey-toolchain: pin the $tag $platform digest in $0" >&2; exit 1 ;;
esac
# Checks FILE against the expected SHA-256, computed with shasum or, where it is missing (Windows
# runners), sha256sum, and compared as text: a `-c` check can pass a malformed line. Fails closed on a
# mismatch, an unreadable file or when neither tool exists.
sha256_check() { # EXPECTED FILE
    local actual
    if command -v shasum >/dev/null 2>&1; then actual=$(shasum -a 256 "$2" | cut -d' ' -f1)
    elif command -v sha256sum >/dev/null 2>&1; then actual=$(sha256sum "$2" | cut -d' ' -f1)
    else echo "osprey-toolchain: neither shasum nor sha256sum can verify $2" >&2; return 1
    fi
    [ -n "$actual" ] && [ "$actual" = "$1" ] || { echo "osprey-toolchain: $2 has SHA-256 '$actual', expected $1" >&2; return 1; }
}
# Hash the paths and contents of every installed file. Refuse symlinks, FIFOs
# and devices before reading any contents; the release marker is checked separately.
verify_tree() (
    cd "$1" || return 1
    local special actual
    local -a hash=(sha256sum -b)
    if command -v shasum >/dev/null; then hash=(shasum -b -a 256); fi
    special=$(find . ! -type d ! -type f -print -quit) || return 1
    [[ -z "$special" ]] || return 1
    actual=$(find . -type f ! -path './.release' -exec "${hash[@]}" {} + | LC_ALL=C sort | "${hash[@]}") || return 1
    [[ "${actual%% *}" == "$tree" ]] || { echo "osprey-toolchain: $platform tree digest is ${actual%% *}, expected $tree" >&2; return 1; }
)
if [[ -f "$dir/.release" && ! -L "$dir/.release" ]] && [[ "$(cat "$dir/.release")" == "$tag-$platform-$sha" ]] && verify_tree "$dir" 2>/dev/null; then
    exit 0
fi
name="osprey-${tag#v}-$platform"
scratch=$(mktemp -d "${TMPDIR:-/tmp}/osprey-toolchain.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
curl -fsSL --retry 3 -o "$scratch/$name.tar.gz" "https://github.com/Nimblesite/osprey/releases/download/$tag/$name.tar.gz"
sha256_check "$sha" "$scratch/$name.tar.gz"
tar -xzf "$scratch/$name.tar.gz" -C "$scratch"
curl -fsSL --retry 3 -o "$scratch/source.tar.gz" "https://codeload.github.com/Nimblesite/osprey/tar.gz/$source_commit"
sha256_check "$source_sha" "$scratch/source.tar.gz"
mkdir -p "$scratch/source"
tar -xzf "$scratch/source.tar.gz" -C "$scratch/source" --strip-components=1 \
    "osprey-$source_commit/src/osprey/packages" "osprey-$source_commit/src/osprey/examples/wasm/wasi-shim.mjs"
mkdir -p "$scratch/$name/packages" "$scratch/$name/native-host"
for manifest in "$scratch/source/src/osprey/packages"/*/osprey.toml; do
    package=$(sed -n 's/^name = "@osprey\/\([a-z0-9-]*\)"$/\1/p' "$manifest")
    [[ -n "$package" ]] && cp -R "$(dirname "$manifest")" "$scratch/$name/packages/$package"
done
cp "$scratch/source/src/osprey/packages/native/host/entry.ospml" "$scratch/source/src/osprey/packages/native/host/slices.ospml" "$scratch/$name/native-host/"
cp "$scratch/source/src/osprey/examples/wasm/wasi-shim.mjs" "$scratch/$name/"
verify_tree "$scratch/$name" || { echo "osprey-toolchain: installed tree differs from its reviewed digest" >&2; exit 1; }
echo "$tag-$platform-$sha" > "$scratch/$name/.release"
rm -rf "$dir"
mkdir -p "$(dirname "$dir")"
mv "$scratch/$name" "$dir"
echo "osprey-toolchain: $tag $platform in $dir"
