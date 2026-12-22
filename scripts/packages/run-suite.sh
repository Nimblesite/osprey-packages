#!/usr/bin/env bash
# Runs one Osprey suite, and fails unless every test it is known to hold ran and passed. An exit code alone cannot
# say so: a program that stops partway can still exit 0 (Nimblesite/osprey#864). scripts/packages/suite-tests.tsv
# holds each suite's count; a test added or removed changes it in the same commit.
# Usage: scripts/packages/run-suite.sh <osprey> test <suite> [argument...]
set -euo pipefail
suite=${3:?usage: run-suite.sh <osprey> test <suite> [argument...]}
key=$suite${REGISTRY_LIVE_SHARD:+:$REGISTRY_LIVE_SHARD}
expected=$(awk -F '\t' -v key="$key" '$1 == key { print $2; found++ } END { exit found != 1 }' "$(dirname "$0")/suite-tests.tsv") ||
  { echo "run-suite: $key needs one line in scripts/packages/suite-tests.tsv" >&2; exit 2; }
log=$(mktemp)
trap 'rm -f "$log"' EXIT
"$@" | tee "$log"
for line in "1..$expected" "# tests=$expected passed=$expected failed=0 skipped=0"; do
  [[ $(grep -cFx "$line" "$log") == 1 ]] || { echo "run-suite: $key did not report \"$line\"; see scripts/packages/suite-tests.tsv" >&2; exit 1; }
done
