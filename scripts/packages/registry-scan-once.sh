#!/bin/sh
# Bridge the native Osprey status report to the job scheduler's exit status.
set -eu
case "${0##*/}" in
  registry-collect-once) binary=/usr/local/bin/osprey-registry-collect ;;
  registry-scan-once|registry-scan-once.sh) binary=${REGISTRY_SCAN_BINARY:-/usr/local/bin/osprey-registry-scan} ;;
  *) exit 1 ;;
esac
# Every line the job prints (forge:, Bail out!, status) goes to the job log; only a final `status: 0` succeeds.
result=$(printf '%s\n' "${1:-}" | "$binary")
printf '%s\n' "$result" >&2
test "$(printf '%s\n' "$result" | tail -n 1)" = 'status: 0'
