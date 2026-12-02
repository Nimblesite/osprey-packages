#!/bin/sh
# The one-shot job wrapper passes every output line to the job log and succeeds only on a final `status: 0`.
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
wrapper="$(cd "$(dirname "$0")" && pwd)/registry-scan-once.sh"
check() { # name, job output, expected exit status
  printf '#!/bin/sh\nprintf "%s"\n' "$2" > "$dir/job"
  chmod +x "$dir/job"
  status=0
  REGISTRY_SCAN_BINARY="$dir/job" "$wrapper" 2> "$dir/log" > "$dir/out" || status=$?
  [ "$status" = "$3" ] || { echo "not ok: $1 exited $status, expected $3"; exit 1; }
  [ "$(cat "$dir/log")" = "$(printf "$2")" ] || { echo "not ok: $1 did not log its output"; exit 1; }
  [ ! -s "$dir/out" ] || { echo "not ok: $1 wrote to stdout"; exit 1; }
  echo "ok - $1"
}
check "idle queue" 'status: 0\n' 0
check "work logged before success" 'forge: GET /repositories/1/installation status 404\nstatus: 0\n' 0
check "refused work" 'forge: unusable reply: installation-token\nstatus: 1\n' 1
check "integrity fault" 'Bail out! integer overflow: 1 + 2\nstatus: 70\n' 1
check "status not last" 'status: 0\nforge: late line\n' 1
check "no output" '' 1
