#!/usr/bin/env bash
# Production takes main and nothing else. This proves every guard is in place: deploy.sh refuses each
# deploying step on another branch, the deploy workflows fail on any other ref, and Google only
# federates the production deploy identity for refs/heads/main.
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
"$root/scripts/packages/test-roll-registry-image.sh"
"$root/scripts/packages/test-migration-identity.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

GIT_LFS_SKIP_SMUDGE=1 git clone -q --no-hardlinks "$root" "$work/repo"
cp "$root/src/manager/ops/"deploy{,-supabase}.sh "$work/repo/src/manager/ops/"
cp "$root/scripts/packages/check-website-release.sh" "$work/repo/scripts/packages/"
git -C "$work/repo" checkout -q -b not-main
for step in all local supabase infra github database reviewer release ship forge; do
  if out="$(cd "$work/repo" && src/manager/ops/deploy.sh production "$step" 2>&1)"; then
    echo "deploy.sh production $step ran on a branch other than main" >&2; exit 1
  fi
  grep -Fq "deploys run from main only" <<<"$out" || { echo "deploy.sh production $step failed for another reason: $out" >&2; exit 1; }
done

# A read-only smoke check on a feature branch uses the existing service and public endpoints.
mkdir -p "$work/bin" "$work/repo/target/deploy/production"
printf 'DOMAIN=example.test\nGCP_PROJECT_ID=test-project\n' > "$work/repo/src/manager/ops/deploy.env"
printf '{"ref":"fixture","publishable_key":"public"}\n' > "$work/repo/target/deploy/production/supabase.json"
cat > "$work/bin/gcloud" <<'MOCK'
#!/bin/sh
test "$*" = 'run services describe osprey-registry-production --region=us-central1 --project=test-project --format=value(status.url)' || exit 97
echo https://fixture.run.app
MOCK
cat > "$work/bin/curl" <<'MOCK'
#!/bin/sh
output=
previous=
for url do
  if [ "$previous" = -o ]; then output=$url; fi
  previous=$url
  case "$url" in -X|--request|--data*) exit 98;; esac
done
if [ -n "${SERVED_SITE:-}" ]; then
  case "$url" in
    https://packages.example.test/*)
      path=${url#https://packages.example.test/}
      case "$path" in ''|*/) path=${path}index.html;; esac
      cp "$SERVED_SITE/$path" "$output" || exit 99
      printf 200
      exit 0;;
  esac
fi
case "$url" in
  https://packages-api.example.test/v1/packages) printf %s "$CATALOG_STATUS";;
  https://packages.example.test/) printf 200;;
  https://package.example.test/*) printf %s "$WEBSITE_REDIRECT";;
  https://fixture.run.app/v1/packages) printf 403;;
  https://fixture.supabase.co/rest/v1/*) printf 406;;
  *) exit 98;;
esac
MOCK
chmod +x "$work/bin/"*
# Advancing releases runs on any branch (it deploys nothing) and names deploy.env's project and region, never gcloud's default.
mkdir -p "$work/advance"
cat > "$work/advance/gcloud" <<'MOCK'
#!/bin/sh
echo "$*" >> "$ADVANCE_LOG"
MOCK
chmod +x "$work/advance/gcloud"
(cd "$work/repo" && ADVANCE_LOG="$work/advance.log" PATH="$work/advance:$PATH" src/manager/ops/deploy.sh production advance 2>/dev/null)
printf '%s\n' 'run jobs execute osprey-registry-production-collect --region=us-central1 --project=test-project --wait' \
  'run jobs execute osprey-registry-production-scan --region=us-central1 --project=test-project --wait' | diff - "$work/advance.log"
printf '#!/bin/sh\nexit 1\n' > "$work/advance/gcloud"
if (cd "$work/repo" && PATH="$work/advance:$PATH" src/manager/ops/deploy.sh production advance 2>/dev/null); then echo "a failed collector run passed advance" >&2; exit 1; fi

smoke() { (cd "$work/repo" && PATH="$work/bin:$PATH" CATALOG_STATUS="$1" WEBSITE_REDIRECT="${2-308 https://packages.example.test/release/?from=registry}" src/manager/ops/deploy.sh production smoke); }
smoke 200
if smoke 200 "308 https://packages.example.test/"; then echo "wrong website redirect passed" >&2; exit 1; fi
if smoke 503; then echo "unavailable catalog passed production smoke" >&2; exit 1; fi

mkdir -p "$work/archive/docs/for-ai" "$work/archive/docs/issue-graph" "$work/archive/release" "$work/archive/signin"
for path in index.html docs/for-ai/index.html docs/issue-graph/index.html issue-graph.0123456789ab.js llms.txt release/index.html signin/index.html module.mjs style.css site.wasm; do echo "$path" > "$work/archive/$path"; done
cp -R "$work/archive" "$work/served"
verify_site() {
  PATH="$work/bin:$PATH" SERVED_SITE="$work/served" WEBSITE_REDIRECT='308 https://packages.example.test/release/?from=registry' \
    "$root/scripts/packages/check-website-release.sh" https://packages.example.test "$work/archive"
}
verify_site
echo stale > "$work/served/site.wasm"
if verify_site; then echo "stale deployed WASM passed" >&2; exit 1; fi
cp "$work/archive/site.wasm" "$work/served/site.wasm"
echo stale > "$work/served/docs/issue-graph/index.html"
if verify_site; then echo "stale issue graph passed" >&2; exit 1; fi
cp "$work/archive/docs/issue-graph/index.html" "$work/served/docs/issue-graph/index.html"
echo stale > "$work/served/issue-graph.0123456789ab.js"
if verify_site; then echo "stale issue graph script passed" >&2; exit 1; fi

# Record production operations without contacting providers, including a migration failure.
rollout() (
  # shellcheck disable=SC1091
  source "$root/src/manager/ops/deploy.sh" production "$1"
  for action in require_main load_config ensure_project ensure_spend_cap step_supabase step_infra step_github dispatch step_smoke; do
    eval "$action() { echo $action; }"
  done
  local migration_status="$2"
  step_database() { echo step_database; return "$migration_status"; }
  log() { :; }
  main
)
for entry in all release; do
  rollout "$entry" 0 > "$work/steps"
  printf '%s\n' require_main load_config ensure_project ensure_spend_cap step_supabase step_infra step_github step_database dispatch step_smoke | diff - "$work/steps"
done
set +e
( set -e; rollout release 1 ) > "$work/steps"
failed=$?
set -e
[[ "$failed" != 0 && "$(tail -1 "$work/steps")" == step_database ]] || { echo "failed migration did not stop release" >&2; exit 1; }

# The reviewer step names a GitHub account, never a registry ID, and stops when nobody was appointed.
appoint() (
  source "$root/src/manager/ops/deploy.sh" production reviewer
  WORK="$work/repo/target/deploy/production"
  printf '{"ref":"fixture","pooler_host":"pooler.example.test"}\n' > "$WORK/supabase.json"
  SUPABASE_ORG_ID=fixture-org
  supabase_api() {
    case "$2" in
      /projects) printf '%s' '[{"id":"bbbbbbbbbbbbbbbbbbbb","name":"osprey-registry-production","organization_id":"other"},{"id":"aaaaaaaaaaaaaaaaaaaa","name":"osprey-registry-production","organization_slug":"fixture-org"}]' ;;
      /projects/aaaaaaaaaaaaaaaaaaaa/config/database/pooler) printf '%s' '[{"db_host":"aws-1-us-east-2.pooler.supabase.com"}]' ;;
      *) return 1 ;;
    esac
  }
  owner_version() { echo 7; }
  owner_password() { [[ "$1" == 7 ]] && echo private-fixture-password; }
  log() { :; }
  psql() {
    [[ "$*" != *private-fixture* && "$PGPASSWORD" == private-fixture-password && "$PGHOST" == aws-1-us-east-2.pooler.supabase.com && "$PGUSER" == postgres.aaaaaaaaaaaaaaaaaaaa && "$PGSSLMODE" == verify-full ]] || exit 95
    [[ "$*" == *"issuer=https://aaaaaaaaaaaaaaaaaaaa.supabase.co/auth/v1"* && "$*" == *"github=$REVIEWER_GITHUB_ID"* ]] || exit 96
    grep -Fxq "SELECT registry.appoint_release_reviewer(registry.release_reviewer_candidate(:'issuer', :'github'), :'issuer', :'github');" || exit 97
    echo "$APPOINTED"
  }
  step_reviewer
)
REVIEWER_GITHUB_ID=421 APPOINTED=11111111-1111-4111-8111-111111111111 appoint
for refused in "421|" "|x" "octocat|x" "042|x"; do
  if (REVIEWER_GITHUB_ID="${refused%%|*}" APPOINTED="${refused#*|}" appoint) 2>/dev/null; then echo "reviewer step accepted: $refused" >&2; exit 1; fi
done

# No provider ambiguity or stale local destination can proceed to credential access.
(
  source "$root/src/manager/ops/deploy.sh" production reviewer
  SUPABASE_ORG_ID=fixture
  export REVIEWER_GITHUB_ID=421
  owner_version() { touch "$work/credential-read"; return 1; }
  project='{"name":"osprey-registry-production","id":"aaaaaaaaaaaaaaaaaaaa","organization_id":"fixture"}'
  supabase_api() {
    case "$2" in
      /projects) printf '%s' "$projects" ;;
      /projects/aaaaaaaaaaaaaaaaaaaa/config/database/pooler) printf '%s' "$poolers" ;;
      *) return 1 ;;
    esac
  }
  for reason in duplicate wrong-org missing wrong-domain multiline-host missing-pooler; do
    projects="[$project]"
    poolers='[{"db_host":"aws-1-us-east-2.pooler.supabase.com"}]'
    case "$reason" in
      duplicate) projects="[$project,$project]" ;;
      wrong-org) projects=${projects/fixture/other} ;;
      missing) projects='[]' ;;
      wrong-domain) poolers='[{"db_host":"supabase.example.test"}]' ;;
      multiline-host) poolers='[{"db_host":"aws-1-us-east-2.pooler.supabase.com\ninvalid"}]' ;;
      missing-pooler) poolers='[]' ;;
    esac
    if (step_reviewer); then exit 1; fi
    [[ ! -e "$work/credential-read" ]]
  done
)

# Assert provider requests carry credentials to the destination without placing them in argv.
(
  source "$root/src/manager/ops/deploy.sh" production release
  export SUPABASE_ACCESS_TOKEN=private-fixture-token CLOUDFLARE_API_TOKEN=private-fixture-cloud
  export GITHUB_OAUTH_CLIENT_ID_PRODUCTION=test-client GITHUB_OAUTH_CLIENT_SECRET_PRODUCTION=private-fixture-oauth
  export DOMAIN=example.test SUPABASE_ORG_ID=fixture SUPABASE_REGION=fixture
  jq() {
    [[ "$*" != *private-fixture* ]] || exit 93
    command jq "$@"
  }
  curl() {
    [[ "$*" != *private-fixture* ]] || exit 94
    local previous="" arg auth=""
    for arg do
      if [[ "$previous" == -H && "$arg" == @* ]]; then auth="$(cat "${arg#@}")"; fi
      previous="$arg"
    done
    case "${!#}" in
      *cloudflare*) [[ "$auth" == "Authorization: Bearer $CLOUDFLARE_API_TOKEN" ]] ;;
      *) [[ "$auth" == "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" ]] && cat > "$work/request.json" ;;
    esac
  }
  openssl() { echo private-fixture-password; }
  secret_put() { cat >/dev/null; }
  cloudflare_api /zones
  supabase_create
  command jq -e '.db_pass == "private-fixture-password"' "$work/request.json" >/dev/null
  supabase_auth fixture
  command jq -e '.external_github_secret == "private-fixture-oauth"' "$work/request.json" >/dev/null
)

# The dispatch response identifies the only run this operator may accept.
verify_dispatch() (
  source "$root/src/manager/ops/deploy.sh" production release
  RELEASE_SHA="$(git rev-parse HEAD)"
  gh() {
    if [[ "$1 $2" == "workflow run" ]]; then
      [[ "$*" == *"expected_sha=$RELEASE_SHA"* ]] || return 91
      echo "$1" >> "$work/dispatched"
      echo "$DISPATCH_URL"
    elif [[ "$1 $2 $3" == "run watch 123" ]]; then
      echo watched >> "$work/dispatched"
    else
      return 92
    fi
  }
  dispatch
)
DISPATCH_URL=https://github.com/Nimblesite/osprey-packages/actions/runs/123 verify_dispatch
printf '%s\n' workflow watched | diff - "$work/dispatched"
if DISPATCH_URL=https://github.com/other/project/actions/runs/123 verify_dispatch; then exit 1; fi

need() { grep -Fq -- "$2" "$root/$1" || { echo "$1 lost its main-only guard: $2" >&2; exit 1; }; }
need .github/workflows/pages.yml 'run: test "$GITHUB_REF" = refs/heads/main'
need .github/workflows/pages.yml 'needs: main-only'
need .github/workflows/pages.yml 'run: test "$GITHUB_SHA" = "$EXPECTED_SHA"'
need .github/workflows/pages.yml 'branches: [main]'
need .github/workflows/pages.yml 'needs: [image, database]'
need src/manager/ops/terraform/identity.tf "assertion.ref == 'refs/heads/main'"
need src/manager/ops/deploy.sh '--ref main'
echo "deploys run from main only: 11 deploy.sh steps refused, 5 guards present"

# [PACKAGE-HOSTED-RELEASE] No deployment can reach an external mutation until
# CI has passed on the exact merged git tree (either reused from a verified
# pull_request ci.yml run with identical tree SHA, or re-run in this workflow).
node --test "$root/scripts/packages/test-deploy-pipeline.mjs"

ruby -ryaml - "$root" <<'RUBY'
root = ARGV.fetch(0)
deploy = YAML.safe_load_file("#{root}/.github/workflows/pages.yml").fetch("jobs")
ci = YAML.safe_load_file("#{root}/.github/workflows/ci.yml", aliases: true)
triggers = ci.fetch(true) { ci.fetch("on") }
abort "CI must expose workflow_call" unless triggers.key?("workflow_call")
audit = deploy.fetch("audit")
abort "Expected same-SHA reusable CI" unless audit.fetch("uses") == "./.github/workflows/ci.yml" &&
  audit.fetch("needs") == "main-only" &&
  audit.fetch("if") == "needs.main-only.outputs.skip_audit != 'true'" &&
  audit.keys.sort == %w[if name needs uses]
gate = deploy.fetch("audit-gate")
abort "Expected fail-closed audit-gate joining main-only and audit" unless gate.fetch("needs").sort == %w[audit main-only] &&
  gate.fetch("if") == "always()"
gate_run = gate.fetch("steps").map { |s| s["run"].to_s }.join("\n")
abort "audit-gate must require main-only success and either verified reuse or audit success" unless
  gate_run.include?('test "${{ needs.main-only.result }}" = success') &&
  gate_run.include?('test -n "${{ needs.main-only.outputs.reuse_run_id }}"') &&
  gate_run.include?('test "${{ needs.audit.result }}" = success')
image = deploy.fetch("image")
abort "Expected an immutable image receipt before migration" unless deploy.fetch("database")["needs"] == "image" &&
  image.fetch("outputs")["reviewed_image"] == '${{ steps.push.outputs.image }}'
api = deploy.fetch("api")
rollout = api.fetch("steps").find { |step| step["id"] == "rollout" }
abort "Rollout must wait for migration and use the reviewed image" unless api.fetch("needs").sort == %w[database image] &&
  rollout.fetch("env")["REVIEWED_IMAGE"] == '${{ needs.image.outputs.reviewed_image }}'
abort "Pages deployment must wait for the API" unless deploy.fetch("deploy").fetch("needs").include?("api")
depends_on_gate = lambda do |job|
  job == "audit-gate" || Array(deploy.fetch(job)["needs"]).any? { |parent| depends_on_gate.call(parent) }
end
# GitHub skips a job when ANY ancestor was skipped, unless the job states its own condition: run 49758944933 reused the
# pull request's CI, skipped every deploy job and still ended green. Each job names its parents; `shipped` reports the truth.
shipping = %w[build deploy verify image database api]
shipping.each do |job|
  parents = Array(deploy.fetch(job)["needs"])
  abort "#{job} can proceed without a successful CI audit gate" unless depends_on_gate.call(job)
  expected = "${{ !cancelled() && #{parents.map { |parent| "needs.#{parent}.result == 'success'" }.join(" && ")} }}"
  abort "#{job} must run exactly when its parents succeeded: if: #{expected}" unless deploy.fetch(job)["if"] == expected
end
shipped = deploy.fetch("shipped")
shipped_run = shipped.fetch("steps").map { |step| step["run"].to_s }.join("\n")
abort "A deploy that skipped a job must end red" unless shipped.fetch("needs").sort == shipping.sort && shipped.fetch("if") == "always()" &&
  shipping.all? { |job| shipped_run.include?("test \"${{ needs.#{job}.result }}\" = success") }
RUBY
