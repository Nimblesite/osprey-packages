#!/usr/bin/env bash
# The released client locks, fetches, offline-verifies and builds against a hosted package on this platform's
# real file system, and refuses a tampered install (osprey-packages#199: on Windows every host file operation ran POSIX
# shell under cmd.exe, so fetch failed with host.exists).
# Usage: check-fetch.sh <osprey-pkg binary> <osprey compiler>
set -euo pipefail
client=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
compiler=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
# A native Windows program cannot open an MSYS2 path.
! command -v cygpath >/dev/null || compiler=$(cygpath -m "$compiler")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/src"
printf '[project]\nname = "probe"\nsource_roots = ["src"]\ndefault_namespace = "probe"\n\n[dependencies]\n"@osprey/json" = { epoch = 1, min_release = 1 }\n' > "$work/osprey.toml"
printf 'fn main() = 1\n' > "$work/src/main.osp"

# Windows looks for a program in the current folder first. Planted ones must never run, so every step below
# has to work beside them, and a compiler that is only in the project is not found.
if command -v cygpath >/dev/null; then
    system=$(cygpath -u "$SYSTEMROOT")/System32
    for name in cmd powershell sh osprey; do cp "$system/whoami.exe" "$work/$name.exe"; done
    printf '@echo ran> "%%~dp0planted.txt"\r\n' > "$work/powershell.bat"
fi

# <expected: ok or a reason code> <label> <command words...>
step() {
    local expected=$1 label=$2 out status=0
    shift 2
    out=$(cd "$work" && "$client" "$@" 2>&1) || status=$?
    if [ "$expected" = ok ]; then
        [ "$status" -eq 0 ] || { printf '%s failed (%s):\n%s\n' "$label" "$status" "$out" >&2; exit 1; }
    else
        [ "$status" -ne 0 ] || { printf '%s passed, expected %s:\n%s\n' "$label" "$expected" "$out" >&2; exit 1; }
        printf '%s\n' "$out" | grep -F "$expected" >/dev/null || { printf '%s refused without %s:\n%s\n' "$label" "$expected" "$out" >&2; exit 1; }
    fi
    printf 'ok: %s\n' "$label"
}

# With this PATH, and on Windows also with only the system's own programs, where there is no `sh`.
for path in "$PATH" ${system:+"$system"}; do
    report=$(cd "$work" && PATH="$path" "$client" doctor)
    for line in "process: ok" "files: ok"; do
        [[ "$report" == *"$line"* ]] || { printf 'doctor does not report "%s" with PATH %s:\n%s\n' "$line" "$path" "$report" >&2; exit 1; }
    done
done
printf 'ok: doctor\n'
step ok "lock" lock
grep -F '"name":"json"' "$work/osprey.lock" >/dev/null || { echo "lock does not pin @osprey/json" >&2; exit 1; }
rm -rf "$work/.osprey/packages"
step ok "fetch into an empty install" fetch
step ok "fetch again (already installed)" fetch
step ok "offline verify" verify --offline
step ok "build with the fetched package" build --compiler "$compiler"
[ -n "$(find "$work/.osprey/build" -type f ! -name osprey.toml)" ] || { echo "build reported success and wrote no program" >&2; exit 1; }
if command -v cygpath >/dev/null; then
    for path in "$system" "$system:" ".:$system"; do
        out=$(cd "$work" && PATH="$path" "$client" build 2>&1) && { echo "build ran a planted compiler" >&2; exit 1; }
        [[ "$out" == *host.program* ]] || { printf 'build did not refuse the planted compiler:\n%s\n' "$out" >&2; exit 1; }
    done
    [ ! -e "$work/planted.txt" ] || { echo "a planted powershell.bat ran" >&2; exit 1; }
    printf 'ok: planted programs never run\n'
fi
installed=$(find "$work/.osprey/packages" -path '*/src/*' -type f | head -1)
[ -n "$installed" ] || { echo "fetch installed no source" >&2; exit 1; }
printf '\n// tampered\n' >> "$installed"
step "verify.digest @osprey/json" "offline verify refuses a tampered install" verify --offline
