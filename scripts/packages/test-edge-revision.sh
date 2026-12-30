#!/usr/bin/env bash
# Tests check-edge-revision.sh (#245): it is quiet only when the reply carries this exact file's SHA-256.
set -euo pipefail
check=$(dirname "$0")/check-edge-revision.sh
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
printf 'export default {};\n' > "$dir/edge.js"
digest=$(sha256sum "$dir/edge.js" | cut -d ' ' -f 1)
other=$(printf 'x' | sha256sum | cut -d ' ' -f 1)
fails=0
# expect <name> <warn|quiet> <header lines...>
expect() {
  local name=$1 want=$2 out got=quiet
  shift 2
  printf '%s\r\n' 'HTTP/2 200' "$@" '' > "$dir/headers"
  out=$("$check" "$dir/headers" "$dir/edge.js")
  case $out in *'::warning title=The live edge Worker is not the one on main::'*) got=warn ;; esac
  [ "$(printf '%s\n' "$out" | wc -l)" -eq 1 ] || got="many lines"
  if [ "$got" = "$want" ]; then echo "ok - $name"; else echo "not ok - $name: $got: $out"; fails=$((fails + 1)); fi
}
expect 'the same revision' quiet "x-edge-revision: $digest"
expect 'header names in any case' quiet "X-Edge-Revision: $digest"
expect 'the last revision header decides' quiet "x-edge-revision: $other" "x-edge-revision: $digest"
expect 'another revision' warn "x-edge-revision: $other"
expect 'a worker from before the binding' warn 'content-type: application/json'
expect 'a malformed revision' warn "x-edge-revision: $digest-x"
expect 'a short revision' warn 'x-edge-revision: abc'
expect 'the revision in another header' warn "x-other: $digest" "x-edge-revision-old: $digest"
out=$("$check" "$dir/headers" "$dir/edge.js")
case $out in *"reports 'no revision'"*"edge.js is $digest"*'terraform apply'*) echo 'ok - the warning names both revisions and the remedy' ;; *) echo "not ok - warning text: $out"; fails=$((fails + 1)) ;; esac
if "$check" "$dir/headers" "$dir/absent.js" >/dev/null 2>&1; then echo 'not ok - a missing worker file passed'; fails=$((fails + 1)); else echo 'ok - a missing worker file fails'; fi
[ "$fails" = 0 ]
