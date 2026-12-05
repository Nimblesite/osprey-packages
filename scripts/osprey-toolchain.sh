#!/usr/bin/env bash
# Install the compiler and runtime archives of a pinned public release [PACKAGE-RELEASED-OSPREY].
# Registry packages are distributed separately. To bump, verify the new archives and pin both
# each archive digest and its extracted tree digest.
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
tag=v0.37.1
case "${OSPREY_PLATFORM:-$(uname -s)-$(uname -m)}" in
    Darwin-arm64 | darwin-arm64) platform=darwin-arm64 ;;
    Linux-x86_64 | linux-x64) platform=linux-x64 ;;
    MINGW*-x86_64 | MSYS*-x86_64 | win32-x64) platform=win32-x64 ;;
    *) echo "osprey-toolchain: no Osprey release for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
case "$tag-$platform" in
    v0.37.1-darwin-arm64) sha=73344c0b884536ff0c27af9092908d4b39de121b547f59284403d4f202267692; tree=1902adaff2d13d3b183499ff1f441ba820d06c828c01285ff2ee19c18752b9bf ;;
    v0.37.1-linux-x64) sha=fe7762d8c1b33b8e301bdedf58e74226b08a0c78e158664c3dce0193a92578bb; tree=3b95af76fb6967c2a979f14d4f776956662ae7e406c9f0897d41e66a220672bf ;;
    v0.37.1-win32-x64) sha=821d68057a56c43d80b8c7c8f2f282bf55627b306865f11451e890f520c1f39f; tree=86e3808987c71ce5343061f8955e647ea2022a0d87503c7926327533d60409ae ;;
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
