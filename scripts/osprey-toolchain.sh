#!/usr/bin/env bash
# Install the compiler and runtime archives of a pinned public release [PACKAGE-RELEASED-OSPREY].
# Registry packages are distributed separately. To bump, verify the new archives and pin both
# each archive digest and its extracted tree digest, then move scripts/packages/issue-graph.sh to the same tag.
# Usage: scripts/osprey-toolchain.sh [--verify-only] [dir] | --verify-host-paths < member-list
set -euo pipefail
verify_host_paths() {
    local status=0
    LC_ALL=C grep -Ei '\.osp(ml)?/?$|(^|/)osprey\.toml/?$|(^|/)@osprey(/|$)' >/dev/null || status=$?
    if [[ $status != 1 ]]; then
        echo 'osprey-toolchain: host distributions must exclude Osprey sources and packages' >&2
        return 1
    fi
}
if [[ ${1:-} == --verify-host-paths ]]; then
    verify_host_paths
    exit
fi

here=$(cd "$(dirname "$0")/.." && pwd)
verify_only=false
if [[ ${1:-} == --verify-only ]]; then
    verify_only=true
    shift
fi
dir=${1:-$here/target/osprey}
tag=v0.51.2
case "${OSPREY_PLATFORM:-$(uname -s)-$(uname -m)}" in
    Darwin-arm64 | darwin-arm64) platform=darwin-arm64 ;;
    Linux-x86_64 | linux-x64) platform=linux-x64 ;;
    MINGW*-x86_64 | MSYS*-x86_64 | win32-x64) platform=win32-x64 ;;
    *) echo "osprey-toolchain: no Osprey release for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
case "$tag-$platform" in
    v0.51.2-darwin-arm64) sha=69e529ab67d9ca5b4fc82b521c6f39a09906194dd7dbb3e654e261a547721907; tree=10e450cff673338483613278da2d1d16ab1587bc3b15bf6630c8a8c2881de379 ;;
    v0.51.2-linux-x64) sha=f3219d8115cd94eda5b01cd39731a626d0b4f7060ad6ce4d460d9277ae059bc0; tree=fc175243b2d9cba352752f06ab17a0ba62daf1379e66936443b1566f08347fbf ;;
    v0.51.2-win32-x64) sha=5bbbe7aac5f01a29cde6af8a02c62d111883d5ab473582b9d4944b156608da33; tree=0229fc0d7b08dea350f53234635e2022264039d27394c175748e9c0c0d254282 ;;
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
    find . -print | verify_host_paths || return 1
    actual=$(find . -type f ! -path './.release' -exec "${hash[@]}" {} + | LC_ALL=C sort | "${hash[@]}") || return 1
    [[ "${actual%% *}" == "$tree" ]] || { echo "osprey-toolchain: $platform tree digest is ${actual%% *}, expected $tree" >&2; return 1; }
)
if [[ -f "$dir/.release" && ! -L "$dir/.release" ]] && [[ "$(cat "$dir/.release")" == "$tag-$platform-$sha" ]] && verify_tree "$dir" 2>/dev/null; then
    exit 0
fi
if "$verify_only"; then
    echo "osprey-toolchain: missing or modified installation of $tag ($platform)" >&2
    exit 1
fi
name="osprey-${tag#v}-$platform"
scratch=$(mktemp -d "${TMPDIR:-/tmp}/osprey-toolchain.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
curl -fsSL --retry 3 -o "$scratch/$name.tar.gz" "https://github.com/Nimblesite/osprey/releases/download/$tag/$name.tar.gz"
sha256_check "$sha" "$scratch/$name.tar.gz"
tar -tzf "$scratch/$name.tar.gz" | verify_host_paths
tar -xzf "$scratch/$name.tar.gz" -C "$scratch"
verify_tree "$scratch/$name" || { echo "osprey-toolchain: installed tree differs from its reviewed digest" >&2; exit 1; }
echo "$tag-$platform-$sha" > "$scratch/$name/.release"
rm -rf "$dir"
mkdir -p "$(dirname "$dir")"
mv "$scratch/$name" "$dir"
echo "osprey-toolchain: $tag $platform in $dir"
