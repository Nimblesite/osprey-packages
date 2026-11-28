#!/usr/bin/env bash
# [PACKAGE-SECURITY-SCAN-VERDICT] Hold one real worker transaction open while a second claims the same job.
set -euo pipefail
[[ ${PGHOST:-} == /tmp/osprey-registry.* && ${PGDATABASE:-} == postgres && ${PGPORT:-} == 18873 ]]
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkfifo "$work/input"
worker=(psql -XqAt --no-password -U registry_scan_worker -v ON_ERROR_STOP=1 -v "job=$1")
export SCAN_READY="$work/ready"
export PGAPPNAME="scan-claim-$$"
"${worker[@]}" < "$work/input" > "$work/first" &
first=$!
exec 3>"$work/input"
cat >&3 <<'SQL'
BEGIN;
SELECT registry.claim_pending_scan(:'job')::jsonb->>'ticket';
\! touch "$SCAN_READY"
SQL
deadline=$((SECONDS + 15))
until [[ -f $SCAN_READY ]]; do
  kill -0 "$first" && (( SECONDS < deadline )) || exit 1
  sleep 0.05
done
take="SELECT coalesce(registry.claim_pending_scan(:'job')::jsonb->>'ticket','unclaimed');"
PGAPPNAME="$PGAPPNAME-peer" "${worker[@]}" <<< "$take" > "$work/second" 3>&- &
second=$!
# Commit only when the peer is waiting on the first transaction or has already declined its lease.
until [[ -s "$work/second" ]]; do
  blocked=$(psql -XqAt --no-password -U registry_check -v ON_ERROR_STOP=1 -v "peer=$PGAPPNAME-peer" \
    <<< "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE application_name=:'peer' AND cardinality(pg_blocking_pids(pid))>0);")
  [[ $blocked != t ]] || break
  kill -0 "$second" && (( SECONDS < deadline )) || [[ -s "$work/second" ]] || exit 1
  sleep 0.05
done
printf 'COMMIT;\n' >&3
exec 3>&-
wait "$first"
wait "$second"
[[ $(cat "$work/second") == unclaimed && $("${worker[@]}" <<< "$take") == unclaimed ]]
cat "$work/first"
