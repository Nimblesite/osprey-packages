#!/usr/bin/env bash
# The released client refuses hard-linked sources on every platform and executable sources wherever
# the file system has an executable bit, whatever SYSTEMROOT says (osprey-packages#200, PR #201).
# Usage: check-link-refusal.sh <osprey-pkg binary>
set -euo pipefail
client=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
windows=false
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) windows=true ;; esac

package() {
    rm -rf "$work/pkg" "$work/reg"
    mkdir -p "$work/pkg/src" "$work/reg"
    printf '[project]\nname = "x"\nsource_roots = ["src"]\n[package]\nname = "@demo/x"\nlicense = "MIT"\nsummary = "s"\nkeywords = []\n' > "$work/pkg/osprey.toml"
    printf 'MIT License\n' > "$work/pkg/LICENSE"
    printf 'fn main() = 1\n' > "$work/pkg/src/main.osp"
}

# <expected code or "ok"> <label> [env assignments...]
publish() {
    local expected=$1 label=$2 out status=0
    shift 2
    out=$(cd "$work/pkg" && env "$@" "$client" publish --folder "$work/reg" 2>&1) || status=$?
    if [ "$expected" = ok ]; then
        [ "$status" -eq 0 ] || { printf '%s: clean publish failed (%s):\n%s\n' "$label" "$status" "$out" >&2; exit 1; }
    else
        [ "$status" -ne 0 ] || { printf '%s: published, expected %s:\n%s\n' "$label" "$expected" "$out" >&2; exit 1; }
        printf '%s\n' "$out" | grep -F "$expected" >/dev/null || { printf '%s: refused without %s:\n%s\n' "$label" "$expected" "$out" >&2; exit 1; }
        [ -z "$(find "$work/reg" -type f)" ] || { printf '%s: refused publish left files behind\n' "$label" >&2; exit 1; }
    fi
    echo "ok: $label"
}

environments=("PATH=$PATH")
$windows || environments+=("SYSTEMROOT=C:\\Windows" "OS=Windows_NT")

for spoof in "" "${environments[@]:1}"; do
    package
    publish ok "clean package ${spoof:-native}" ${spoof:+"$spoof"}
    package
    ln "$work/pkg/src/main.osp" "$work/pkg/src/twin.osp"
    publish source.kind.special "hard link ${spoof:-native}" ${spoof:+"$spoof"}
    if ! $windows; then
        package
        printf 'fn extra() = 1\n' > "$work/pkg/src/extra.osp"
        chmod 755 "$work/pkg/src/extra.osp"
        publish source.kind.executable "executable ${spoof:-native}" ${spoof:+"$spoof"}
    fi
done
