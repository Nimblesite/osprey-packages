#!/usr/bin/env bash
# Tests check-builtin-inventory.sh against a stand-in compiler whose reference lists the names it is given.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
fixtures=$here/../../src/manager/core/tests/fixtures/capabilities
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cat > "$dir/osprey" <<'FAKE'
#!/usr/bin/env bash
# osprey --docs <project> --docs-dir <dir> --docs-format markdown
[ "$FAKE_EXIT" = 0 ] || { echo 'the compiler failed'; exit "$FAKE_EXIT"; }
mkdir -p "$4/functions"
printf -- '---\ntitle: "Built-in Functions"\n---\n' > "$4/functions/index.md"
n=0
while IFS= read -r name; do
  n=$((n + 1))
  printf -- '---\nlayout: page\ntitle: "%s (Function)"\n---\n' "$name" > "$4/functions/$n.md"
done < "$FAKE_NAMES"
FAKE
chmod +x "$dir/osprey"
{ jq -r '.builtins[].builtin' "$fixtures/builtins.json"; jq -r '.inert[], .byPrefix[], .ungoverned[].builtin' "$fixtures/inert-builtins.json"; } > "$dir/all"
fails=0
# expect <name> <pass | words the failure must say> : the stand-in's names are on standard input.
expect() {
  local name=$1 want=$2 out status=0
  cat > "$dir/names"
  out=$(FAKE_NAMES="$dir/names" FAKE_EXIT="${FAKE_EXIT:-0}" "$here/check-builtin-inventory.sh" "$dir/osprey" "${LISTS:-$fixtures}" 2>&1) || status=$?
  if [ "$want" = pass ] && [ "$status" = 0 ]; then echo "ok - $name"
  elif [ "$want" != pass ] && [ "$status" != 0 ] && grep -q -F -- "$want" <<< "$out"; then echo "ok - $name"
  else echo "not ok - $name: status $status: $out"; fails=$((fails + 1)); fi
}
expect 'the lists as they stand' pass < "$dir/all"
{ cat "$dir/all"; echo readSecrets; } | expect 'a builtin nobody classified' 'no list classifies'
{ cat "$dir/all"; echo readSecrets; } | expect 'the unclassified builtin is named' 'readSecrets'
{ cat "$dir/all"; echo httpTunnel; } | expect 'a new http builtin still has to be listed' 'httpTunnel'
grep -v -x readFile "$dir/all" | expect 'a gated name the compiler dropped' 'no longer has'
grep -v -x sqrt "$dir/all" | expect 'an inert name the compiler dropped' 'sqrt'
head -n 50 "$dir/all" | expect 'a reference too short to trust' 'too few builtins'
FAKE_EXIT=3 expect 'a compiler that fails' 'the compiler failed' < "$dir/all"
# Lists edited by one jq program, against the same compiler.
edited() {
  mkdir -p "$dir/lists"
  cp "$fixtures/builtins.json" "$dir/lists/"
  jq "$2" "$fixtures/inert-builtins.json" > "$dir/lists/inert-builtins.json"
  LISTS=$dir/lists expect "$1" "$3" < "$dir/all"
}
edited 'a name in two lists' '.inert += ["readFile"]' 'more than one list'
edited 'an ungoverned builtin without its issue' '.ungoverned[0].issue = ""' 'without an issue'
edited 'an issue that is not an issue address' '.ungoverned[0].issue = "later"' 'without an issue'
edited 'a prefixed name filed as inert' '.inert += ["httpGetResponse"] | .byPrefix -= ["httpGetResponse"]' 'prefix rule gates'
edited 'a plain name filed under the prefix rule' '.byPrefix += ["sqrt"] | .inert -= ["sqrt"]' 'without the http or websocket prefix'
[ "$fails" = 0 ]
