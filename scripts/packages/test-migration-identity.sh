#!/usr/bin/env bash
# [PACKAGE-HOSTED-RELEASE] Exercise the operator's migration dispatch without provider access.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
source "$root/src/manager/ops/deploy.sh" production database
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
export GCP_PROJECT_ID=registry-fixture
REGION=us-central1
pin=sha256:$(printf '%064d' 3)
migrator="$(image_repo)/migrator@$pin"
ruby -ryaml -e '
  steps = YAML.load_file(ARGV.fetch(0)).fetch("steps")
  migration, verification = steps
  abort "migration and verification must use the same verified image and owner secret" unless steps.size == 2 &&
    steps.all? { |step| step.values_at("name", "secretEnv") == ["${_MIGRATOR_IMAGE}", ["PGPASSWORD"]] }
  abort "verification must follow migration" unless migration.fetch("id") == "apply-schema" &&
    migration.fetch("entrypoint") == "/usr/local/bin/registry-migrate" &&
    verification.values_at("entrypoint", "waitFor") == ["/bin/bash", ["apply-schema"]]
  abort "verification must use the TLS-verified database connection" unless ([
    "PGHOST=$_HOST", "PGUSER=$_USER", "PGDATABASE=postgres", "PGSSLMODE=verify-full",
    "PGSSLROOTCERT=src/manager/ops/supabase/supabase-root-2021.crt"
  ] - verification.fetch("env")).empty?
  # make _registry-migration-verify proves the upgrade equals a fresh schema with this same flag:
  # a policy deleted from schema.yaml must not keep granting access in production.
  abort "production migration must drop policies removed from schema.yaml" unless
    migration.fetch("args").first(2) == ["migrate", "--allow-destructive"]
  args = verification.fetch("args")
  abort "verification must run with pipefail" unless args.first(3) == ["-euo", "pipefail", "-c"]
  print args.fetch(3)
' "$root/src/manager/ops/cloudbuild-migrate.yaml" > "$work/verify-command"
mkdir "$work/bin"
cat > "$work/bin/psql" <<'SH'
#!/usr/bin/env bash
[[ "$*" == '-XAt -v ON_ERROR_STOP=1 -f scripts/packages/registry-table-inventory.sql' ]] || exit 92
printf '%s\n' 'catalog fixture'
exit "${PSQL_RESULT}"
SH
cat > "$work/bin/ruby" <<'SH'
#!/usr/bin/env bash
[[ "$*" == 'scripts/packages/check-registry-tables.rb' && $(cat) == 'catalog fixture' ]] || exit 93
exit "${CHECK_RESULT}"
SH
chmod +x "$work/bin/psql" "$work/bin/ruby"
verify() {
  PATH="$work/bin:$PATH" PSQL_RESULT="$1" CHECK_RESULT="$2" bash -euo pipefail -c "$(cat "$work/verify-command")"
}
verify 0 0
if verify 1 0 || verify 0 1; then echo "migration accepted a failed policy verification" >&2; exit 1; fi
archive_paths=$(make -s -C "$root" _registry-migration-context)
for input in src/manager/ops/cloudbuild-migrate.yaml scripts/packages/registry-table-inventory.sql scripts/packages/check-registry-tables.rb; do
  [[ " $archive_paths " == *" $input "* && -f "$root/$input" ]] || exit 1
done
ruby -ryaml -e '
  jobs = YAML.load_file(ARGV.fetch(0)).fetch("jobs")
  abort "API rollout must wait for database verification" unless jobs.fetch("api").fetch("needs").include?("database")
  submit = jobs.fetch("database").fetch("steps").filter_map { |step| step["run"] }.find { |body| body.include?("gcloud builds submit") }
  abort "automatic deployment must submit the migration configuration from the reviewed archive" unless submit &&
    submit.include?("_registry-migration-context") &&
    submit.include?(%q(--config="$work/cloudbuild-migrate.yaml"))
' "$root/.github/workflows/pages.yml"
grep -Fq 'migrate --allow-destructive --provider postgres' "$root/Makefile" || {
  echo "the migration check must run the production migrate flags" >&2; exit 1
}
default_account=serviceAccount:123-compute@developer.gserviceaccount.com
migration_account=projects/registry-fixture/serviceAccounts/registry-production-migrate@registry-fixture.iam.gserviceaccount.com
tf() {
  [[ "$*" == 'output -json migration_build' ]] || return 1
  jq -nc --arg account "$migration_account" '{account:$account,bucket:"registry-fixture-registry-migrations"}'
}
gcloud() {
  case "$1 $2 $3" in
    'projects describe registry-fixture') echo 123 ;;
    'secrets get-iam-policy osprey-registry-production-db-owner')
      [[ "$LEGACY" != failed ]] || return 1
      if [[ "$LEGACY" != absent ]]; then
        jq -nc --arg member "$default_account" '{bindings:[{role:"roles/secretmanager.secretAccessor",members:[$member]}]}'
      else echo '{}'; fi ;;
    'secrets remove-iam-policy-binding osprey-registry-production-db-owner')
      [[ "$*" == *"--member=$default_account"* && "$*" == *'--role=roles/secretmanager.secretAccessor'* && "$*" == *'--condition=None'* ]] || return 1
      [[ "$LEGACY" != revoke-failed ]] || return 1
      echo revoke >> "$work/actions" ;;
    'builds submit context')
      [[ "$*" == *"--service-account=$migration_account"* && "$*" == *'--gcs-source-staging-dir=gs://registry-fixture-registry-migrations/source'* ]] || return 1
      [[ "$*" == *"--config=./cloudbuild-migrate.yaml"* && "$*" == *"_OWNER_VERSION=7"* && "$*" == *"_MIGRATOR_IMAGE=$migrator"* ]] || return 1
      echo build >> "$work/actions" ;;
    *) return 1 ;;
  esac
}
for scenario in present absent failed revoke-failed; do
  : > "$work/actions"
  set +e
  ( set -e; LEGACY="$scenario" migrate_build context pooler ref 7 "$migrator" )
  outcome=$?
  set -e
  case "$scenario" in
    present) [[ $outcome == 0 ]]; printf '%s\n' revoke build | diff - "$work/actions" ;;
    absent) [[ $outcome == 0 && $(cat "$work/actions") == build ]] ;;
    failed|revoke-failed) [[ $outcome != 0 && ! -s "$work/actions" ]] ;;
  esac
done

# Reject crossed identities and mutable versions before inspecting or changing IAM.
for scenario in identity version foreign-image mutable-image; do
  : > "$work/actions"
  if (
    LEGACY=present
    version=7
    if [[ $scenario == identity ]]; then
      migration_account=${migration_account/-migrate@/-image@}
    elif [[ $scenario == foreign-image ]]; then migrator="$(image_repo)/api@$pin"
    elif [[ $scenario == mutable-image ]]; then migrator="$(image_repo)/migrator:latest"
    else version=latest; fi
    migrate_build context pooler ref "$version" "$migrator"
  ); then exit 1; fi
  [[ ! -s "$work/actions" ]]
done

# A release selects the owner's numeric version once and carries it across migration and provisioning.
gcloud() {
  if [[ "$1 $2 $3 $4" == 'secrets versions describe latest' ]]; then
    printf '%s' "$version_name"
  elif [[ "$1 $2 $3 $4" == 'secrets versions access 7' ]]; then
    printf '%s' fixture-owner
  else return 1; fi
}
version_name=projects/123/secrets/osprey-registry-production-db-owner/versions/7
[[ "$(owner_version)" == 7 && "$(owner_password 7)" == fixture-owner ]]
for version_name in 'projects/123/secrets/other/versions/7' 'projects/123/secrets/osprey-registry-production-db-owner/versions/latest' ''; do
  if (owner_version); then exit 1; fi
done
