#!/usr/bin/env bash
# Refuses a compiler whose builtins nobody classified [PACKAGE-CAPABILITY-CONFINEMENT]. The capability surface is
# a scan for the builtin names in Surface::table(), so a builtin the table does not know reaches files, processes or
# the network with no grant. This asks the released compiler for every builtin it has (its generated reference) and
# requires each to be in exactly one list: gated (builtins.json, which surface_tests holds equal to the table),
# inert, gated by prefix, or ungoverned with its issue (inert-builtins.json). A stale name fails too.
# Usage: check-builtin-inventory.sh <osprey> [fixture-folder]
set -euo pipefail
osprey=${1:?usage: check-builtin-inventory.sh <osprey> [fixture-folder]}
fixtures=$(cd "${2:-$(dirname "$0")/../../src/manager/core/tests/fixtures/capabilities}" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/project/src"
printf '[project]\nname = "inventory"\nsource_roots = ["src"]\nentry = "src/main.osp"\n' > "$work/project/osprey.toml"
printf 'fn main() = 0\n' > "$work/project/src/main.osp"
"$osprey" --docs "$work/project" --docs-dir "$work/docs" --docs-format markdown > "$work/log" 2>&1 || { cat "$work/log" >&2; exit 1; }
sed -n 's/^title: "\([^" ]*\) (Function)"$/\1/p' "$work"/docs/functions/*.md | LC_ALL=C sort -u > "$work/compiler"
[ "$(wc -l < "$work/compiler")" -ge 200 ] || { echo "check-builtin-inventory: the compiler's reference lists too few builtins to trust" >&2; exit 1; }
jq -r '.builtins[].builtin' "$fixtures/builtins.json" > "$work/gated"
jq -r '.inert[], .byPrefix[], .ungoverned[].builtin' "$fixtures/inert-builtins.json" > "$work/others"
LC_ALL=C sort "$work/gated" "$work/others" > "$work/classified"
status=0
report() {
  [ -z "$2" ] || { printf 'check-builtin-inventory: %s:\n%s\n' "$1" "$2" >&2; status=1; }
}
report 'builtins the compiler has that no list classifies; decide what each reaches, then add it to Surface::table() and builtins.json, or to inert-builtins.json' \
  "$(LC_ALL=C comm -23 "$work/compiler" <(uniq "$work/classified"))"
report 'names in the lists that the compiler no longer has' "$(LC_ALL=C comm -13 "$work/compiler" <(uniq "$work/classified"))"
report 'names in more than one list' "$(uniq -d "$work/classified")"
report 'byPrefix names without the http or websocket prefix' "$(jq -r '.byPrefix[]' "$fixtures/inert-builtins.json" | grep -v -E '^(http|websocket)' || true)"
report 'inert or ungoverned names that the prefix rule gates' "$(jq -r '.inert[], .ungoverned[].builtin' "$fixtures/inert-builtins.json" | grep -E '^(http|websocket)' || true)"
report 'ungoverned builtins without an issue' "$(jq -r '.ungoverned[] | select((.issue // "") | test("^https://github.com/[^/]+/[^/]+/issues/[0-9]+$") | not) | .builtin' "$fixtures/inert-builtins.json")"
[ "$status" = 0 ] && echo "Every one of the compiler's $(wc -l < "$work/compiler" | tr -d ' ') builtins is classified."
exit "$status"
