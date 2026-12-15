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
tag=v0.42.0
case "${OSPREY_PLATFORM:-$(uname -s)-$(uname -m)}" in
    Darwin-arm64 | darwin-arm64) platform=darwin-arm64 ;;
    Linux-x86_64 | linux-x64) platform=linux-x64 ;;
    MINGW*-x86_64 | MSYS*-x86_64 | win32-x64) platform=win32-x64 ;;
    *) echo "osprey-toolchain: no Osprey release for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
case "$tag-$platform" in
    v0.42.0-darwin-arm64) sha=0cc3db6ca57fc30da30e3600444c1252ae9e99a1ddc25ea56516c9a899601969; tree=582ca2c04d396ce1c74a355b172a0014b1b91ca13bef9fa51e7e3aa7b6f8cd2c ;;
    v0.42.0-linux-x64) sha=4e6abb8e3c3f9f8a4771001ac69fc64efa6d4ac64e0b803d7755b2e7c02803e0; tree=3171b33fdaa14c0c57823ae2e65c0eac000ba947a39d901f0d2ca0b59a11dccd ;;
    v0.42.0-win32-x64) sha=6f3b11cb79e0100a7b124d186bf2ca8ae3bcb8753711dbf6940e99d13daa1627; tree=ac51e1f6d0dc4783e2ac0a241d7924d79068125458c7505f56e4fec94bf4fb3b ;;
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
