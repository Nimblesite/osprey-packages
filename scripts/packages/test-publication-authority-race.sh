#!/usr/bin/env bash
# [PACKAGE-HOSTED-PUBLISH-FLOW] Verify the RLS authority check in two real PostgreSQL connections.
set -euo pipefail
[[ ${PGHOST:-} == /tmp/osprey-registry.* && ${PGDATABASE:-} == upgrade && ${PGPORT:-} == 18873 ]]
work=$(mktemp -d)
holder=
peer=
cleanup() {
  for child in "$holder" "$peer"; do
    if [[ -n $child ]]; then kill "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; fi
  done
  rm -rf -- "$work"
}
trap cleanup EXIT
psql=(psql -XqAt --no-password -v ON_ERROR_STOP=1 -v VERBOSITY=verbose)
publish="SELECT registry.publish_approved_release(md5('1')::uuid,'MIT','Test package','[]','[]');"
session="SET registry.session_issuer='issuer'; SET registry.session_provider='123';
SELECT set_config('registry.session_subject',md5('subject')::uuid::text,false),
       set_config('registry.session_digest','sha256:'||repeat('c',64),false);"
revoke="$session SELECT registry.revoke_package_permission(md5('org')::uuid,md5('pkg')::uuid,md5('grant')::uuid);"
release_id=$("${psql[@]}" <<< "SELECT md5('1')::uuid;")
grant_id=$("${psql[@]}" <<< "SELECT md5('grant')::uuid;")

hold() {
  rm -f "$work/input"
  mkfifo "$work/input"
  "${psql[@]}" -U "$1" < "$work/input" > "$work/holder" &
  holder=$!
  exec 3>"$work/input"
  printf 'BEGIN;\n%s\n\\echo held\n' "$2" >&3
  local expires=$((SECONDS + 10))
  until grep -qx held "$work/holder"; do
    kill -0 "$holder" && (( SECONDS < expires )) || return 1
    sleep 0.05
  done
  grep -qx "$3" "$work/holder"
}

wait_for_block() {
  PGAPPNAME="authority-peer-$$" "${psql[@]}" -U "$1" <<< "$2" > "$work/peer" 2> "$work/peer-error" 3>&- &
  peer=$!
  local expires=$((SECONDS + 10))
  local blocked="SELECT EXISTS (SELECT FROM pg_stat_activity WHERE application_name='authority-peer-$$' AND cardinality(pg_blocking_pids(pid))>0);"
  until [[ $("${psql[@]}" <<< "$blocked" 3>&-) == t ]]; do
    kill -0 "$peer" && (( SECONDS < expires )) || { cat "$work/peer" "$work/peer-error" >&2; return 1; }
    sleep 0.05
  done
}

finish_hold() {
  printf '%s;\n' "$1" >&3
  exec 3>&-
  wait "$holder"
  holder=
}

# A fixed snapshot cannot participate in the fresh authority check.
if "${psql[@]}" -U registry_scan_worker <<< "BEGIN ISOLATION LEVEL REPEATABLE READ; $publish COMMIT;" 2> "$work/stale"; then
  echo 'Publication accepted a transaction with a fixed snapshot' >&2; exit 1
fi
grep -q '42501.*row-level security policy.*releases' "$work/stale"

# A worker with a successful insert holds authority until the transaction resolves.
hold registry_scan_worker "$publish" "$release_id"
wait_for_block registry_session_runtime "$revoke"
finish_hold COMMIT
wait "$peer"
peer=
grep -qx "$grant_id" "$work/peer"
[[ $("${psql[@]}" -U registry_scan_worker <<< "SELECT id FROM registry.releases WHERE state='eligible';") == "$release_id" ]]

# Reset the disposable fixture so the second ordering starts from the same approval.
"${psql[@]}" <<< "DELETE FROM registry.release_docs; DELETE FROM registry.release_checks; DELETE FROM registry.releases WHERE id=md5('1')::uuid;
DELETE FROM registry.catalog_dirty;
UPDATE registry.package_permissions SET state='active' WHERE id=md5('grant')::uuid;"
hold registry_session_runtime "$revoke" "$grant_id"
wait_for_block registry_scan_worker "$publish"
finish_hold COMMIT
if wait "$peer"; then echo 'The worker passed the publication check after revocation' >&2; exit 1; fi
peer=
grep -q '42501.*row-level security policy.*releases' "$work/peer-error"
[[ $("${psql[@]}" -U registry_scan_worker <<< "SELECT count(*) FROM registry.releases;") == 0 ]]
[[ $("${psql[@]}" -U registry_scan_worker <<< "SELECT registry.approved_release_job() IS NULL;") == t ]]

# A successful reissue restores permission to sign a new intent while the prior approval stays closed.
reissue="$session SELECT registry.grant_package_permission(md5('org')::uuid,md5('pkg')::uuid,md5('member')::uuid,'publish-release','');"
new_grant=$("${psql[@]}" -U registry_session_runtime <<< "$reissue" | tail -n 1)
[[ $new_grant =~ ^[a-f0-9-]{36}$ && $new_grant != "$grant_id" ]]
[[ $("${psql[@]}" -U registry_scan_worker <<< "SELECT registry.can_submit_version(md5('alice')::uuid,md5('pkg')::uuid) AND registry.approved_release_job() IS NULL;") == t ]]
if "${psql[@]}" -U registry_scan_worker <<< "$publish" 2> "$work/reissued"; then
  echo 'Reissuing a grant revived a prior authorization' >&2; exit 1
fi
grep -q '42501.*row-level security policy.*releases' "$work/reissued"
echo 'PostgreSQL verified both transaction orderings, stale snapshots, and grant reissue'
