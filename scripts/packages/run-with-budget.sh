#!/usr/bin/env bash
# Enforce a per-suite wall-clock budget in CI so test slowdowns fail the build.
# Usage: scripts/packages/run-with-budget.sh <suite-name> <max-seconds> -- <command...>
set -euo pipefail
if [[ $# -lt 4 || "$3" != "--" ]]; then
  echo "usage: $0 <suite-name> <max-seconds> -- <command...>" >&2
  exit 2
fi
name=$1
limit=$2
shift 3
if [[ ! "$limit" =~ ^[1-9][0-9]*$ ]]; then
  echo "invalid budget seconds: $limit" >&2
  exit 2
fi
SECONDS=0
set +e
"$@"
rc=$?
set -e
elapsed=$SECONDS
echo "[budget] ${name}: ${elapsed}s / ${limit}s"
if [[ $rc -ne 0 ]]; then
  exit "$rc"
fi
if (( elapsed > limit )); then
  echo "FAIL: ${name} exceeded CI time budget (${elapsed}s > ${limit}s)" >&2
  exit 1
fi
