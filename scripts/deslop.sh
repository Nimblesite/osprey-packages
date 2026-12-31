#!/usr/bin/env bash
# Runs the released deslop pinned below (SHA-256 checked) over the repo. .deslop.toml fails it (exit 3)
# above its duplication threshold. Usage: scripts/deslop.sh [extra deslop args]
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
tag=v0.54.0
case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) platform=macos-arm64; sha=1b792ec958e1f7795d33f69dfb0bc0cad9e387051e97af02f6f6d6cd44882050 ;;
    Darwin-x86_64) platform=macos-x64; sha=e96064de2fda73e132b98776a4f7c19fbcde354e60cf7b714ba9749ed2d252b3 ;;
    Linux-x86_64) platform=linux-x64; sha=c12425bcd9d694af846f93e13867ffe28fcf8af4d03f556a1da542fc86d2d22d ;;
    Linux-aarch64) platform=linux-arm64; sha=9192139cb0a117f2b1a5d45cb1d9cec78f8426eebf41f4d7b8848e30ff6f48b2 ;;
    *) echo "deslop.sh: no pinned deslop for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
name="deslop-${tag#v}-$platform"
cache="$here/target/deslop-bin"
archive="$cache/$name.tar.gz"
mkdir -p "$cache"
# The cached archive is checked on every run and the binary always comes fresh out of it, so a
# tampered cache or a binary swapped in place never runs.
if ! echo "$sha  $archive" | shasum -a 256 -c - >/dev/null 2>&1; then
    curl -fsSL --retry 3 -o "$archive" "https://github.com/Nimblesite/deslop/releases/download/$tag/$name.tar.gz"
    echo "$sha  $archive" | shasum -a 256 -c - >/dev/null
fi
unpacked=$(mktemp -d "$cache/run.XXXXXX")
trap 'rm -rf -- "$unpacked"' EXIT
tar -xzf "$archive" -C "$unpacked"
bin="$unpacked/$name/deslop"
cd "$here"
status=0
"$bin" . --nohtml --nojson --output target/deslop/gate/report "$@" || status=$?
sed -n '2,4p' target/deslop/gate/report.txt
exit "$status"
