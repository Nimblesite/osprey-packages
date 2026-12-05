#!/usr/bin/env bash
# Implements [PACKAGE-HOSTED-TOPOLOGY] and [PACKAGE-HOSTED-RELEASE]: one idempotent operator command
# that stands up (or converges) an environment: Cloudflare → Cloud Run → Supabase.
#   src/manager/ops/deploy.sh production [all|local|supabase|infra|github|database|reviewer|release|ship|smoke|advance]
# Reads src/manager/ops/deploy.env (template: deploy.env.example). Secrets go through stdin,
# environment variables or Secret Manager, never argv. Every step is safe to re-run.
set -euo pipefail
shopt -s inherit_errexit # a failure inside $(…) stops the run too
export CLOUDSDK_CORE_DISABLE_PROMPTS=1 # never block on a gcloud question

OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$OPS/../../.." && pwd)"
ENV_NAME="${1:?usage: deploy.sh production [step]}"
STEP="${2:-all}"
NAME="osprey-registry-$ENV_NAME"
WORK="$ROOT/target/deploy/$ENV_NAME"
TF_DIR="$OPS/terraform"
CA="$OPS/supabase/supabase-root-2021.crt"
REPO="Nimblesite/osprey-packages"
SUPABASE_API="https://api.supabase.com/v1"

log() { printf '\033[1;36m[deploy %s] %s\033[0m\n' "$ENV_NAME" "$*" >&2; }
die() { printf '\033[1;31m[deploy %s] FATAL: %s\033[0m\n' "$ENV_NAME" "$*" >&2; exit 1; }

read_environment() {
  [[ "$ENV_NAME" == production ]] || die "production is the only environment (a test environment is an exact Prod → Dev copy, paused)"
  [[ -f "$OPS/deploy.env" ]] || die "copy $OPS/deploy.env.example to $OPS/deploy.env (src/manager/ops/README.md)"
  set -a; . "$OPS/deploy.env"; set +a
}

load_config() {
  read_environment
  local var
  for var in terraform gcloud gh jq curl psql openssl; do
    command -v "$var" >/dev/null || die "missing command: $var"
  done
  for var in GCP_PROJECT_ID DOMAIN SUPABASE_ORG_ID SUPABASE_REGION CLOUDFLARE_API_TOKEN; do
    [[ -n "${!var:-}" ]] || die "$var is empty in deploy.env"
  done
  derive_config
  mkdir -p "$WORK"
}

# Everything an account already knows is looked up, never typed.
derive_config() {
  : "${SUPABASE_ACCESS_TOKEN:=$(supabase_cli_token)}"
  [[ -n "$SUPABASE_ACCESS_TOKEN" ]] || die "run \`supabase login\` (or set SUPABASE_ACCESS_TOKEN)"
  local zone; zone="$(cloudflare_api "/zones?name=$DOMAIN" | jq -c '.result[0] // empty')"
  [[ -n "$zone" ]] || die "zone $DOMAIN is not on Cloudflare, or CLOUDFLARE_API_TOKEN cannot read it"
  CLOUDFLARE_ZONE_ID="$(jq -r .id <<<"$zone")"; CLOUDFLARE_ACCOUNT_ID="$(jq -r .account.id <<<"$zone")"
  export SUPABASE_ACCESS_TOKEN CLOUDFLARE_ZONE_ID CLOUDFLARE_ACCOUNT_ID
}

# The token `supabase login` stored in the OS keychain (go-keyring encoding).
supabase_cli_token() {
  local raw; raw="$(security find-generic-password -s "Supabase CLI" -a supabase -w 2>/dev/null || true)"
  [[ "$raw" == go-keyring-base64:* ]] && raw="$(printf '%s' "${raw#go-keyring-base64:}" | base64 -d)"
  printf '%s' "$raw"
}

cloudflare_api() { curl -sS --fail-with-body -H @<(printf 'Authorization: Bearer %s\n' "$CLOUDFLARE_API_TOKEN") "https://api.cloudflare.com/client/v4$1"; }

# Creates the project and links billing when missing; the billing account defaults to the caller's only open one.
ensure_project() {
  gcloud projects describe "$GCP_PROJECT_ID" >/dev/null 2>&1 \
    || { log "creating GCP project $GCP_PROJECT_ID"; gcloud projects create "$GCP_PROJECT_ID" --name="Osprey Registry" >&2; }
  GCP_BILLING_ACCOUNT="$(gcloud billing projects describe "$GCP_PROJECT_ID" --format='value(billingAccountName)' | sed 's|.*/||')"
  if [[ -z "$GCP_BILLING_ACCOUNT" ]]; then
    local open; open="$(gcloud billing accounts list --filter=open=true --format='value(name)' | sed 's|.*/||')"
    [[ "$(wc -l <<<"$open" | tr -d ' ')" == 1 && -n "$open" ]] || die "link a billing account: gcloud billing projects link $GCP_PROJECT_ID --billing-account=<ID>"
    gcloud billing projects link "$GCP_PROJECT_ID" --billing-account="$open" >/dev/null
    GCP_BILLING_ACCOUNT="$open"
  fi
}

host() { printf '%s.%s' "$1" "$DOMAIN"; }
upper() { printf '%s' "$1" | tr '[:lower:]' '[:upper:]'; }

supabase_api() { # METHOD PATH [stdin body]
  curl -sS --fail-with-body -X "$1" -H @<(printf 'Authorization: Bearer %s\n' "$SUPABASE_ACCESS_TOKEN") \
    -H "Content-Type: application/json" ${3:+--data-binary @-} "$SUPABASE_API$2"
}

secret_put() { # NAME (value on stdin)
  if gcloud secrets describe "$1" --project="$GCP_PROJECT_ID" >/dev/null 2>&1; then
    gcloud secrets versions add "$1" --data-file=- --project="$GCP_PROJECT_ID" >/dev/null
  else
    gcloud secrets create "$1" --data-file=- --replication-policy=automatic --project="$GCP_PROJECT_ID" >/dev/null
  fi
}

owner_version() {
  local name version
  name="$(gcloud secrets versions describe latest --secret="$NAME-db-owner" --project="$GCP_PROJECT_ID" --format='value(name)')" || return 1
  version="${name##*/}"
  [[ "$name" == projects/*"/secrets/${NAME}-db-owner/versions/${version}" && "$version" =~ ^[1-9][0-9]*$ ]] || die "invalid database owner secret version"
  printf '%s' "$version"
}

owner_password() { gcloud secrets versions access "$1" --secret="$NAME-db-owner" --project="$GCP_PROJECT_ID"; }

REGION=us-central1 # the cheapest US GCP region (Tier 1 pricing for Cloud Run, Storage, KMS, Artifact Registry)
# --- Cost guard [PACKAGE-HOSTED-SPEND-CAP]: alerts plus a hard stop, before anything can spend --
BUDGET=50 # in the billing account's own currency (AUD here); the API rejects any other
CAP_NAME=osprey-registry-spend-cap

# Both environments share the project, so the cap is one project singleton, not per-environment Terraform.
ensure_spend_cap() {
  gcloud services enable billingbudgets.googleapis.com cloudbilling.googleapis.com pubsub.googleapis.com \
    storage.googleapis.com secretmanager.googleapis.com cloudresourcemanager.googleapis.com serviceusage.googleapis.com iam.googleapis.com \
    workflows.googleapis.com eventarc.googleapis.com --project="$GCP_PROJECT_ID" >/dev/null
  gcloud pubsub topics describe "$CAP_NAME" --project="$GCP_PROJECT_ID" >/dev/null 2>&1 \
    || gcloud pubsub topics create "$CAP_NAME" --project="$GCP_PROJECT_ID" >/dev/null
  cap_workflow
  ensure_budget
}

# Unlinks billing once the month's cost reaches the budget. A declarative Cloud Workflow, not code:
# its identity holds only Project Billing Manager plus what Eventarc delivery needs.
cap_workflow() {
  local sa="$CAP_NAME@$GCP_PROJECT_ID.iam.gserviceaccount.com" role
  gcloud iam service-accounts describe "$sa" --project="$GCP_PROJECT_ID" >/dev/null 2>&1 \
    || gcloud iam service-accounts create "$CAP_NAME" --display-name="Unlinks billing at the budget" --project="$GCP_PROJECT_ID" >/dev/null
  for role in billing.projectManager workflows.invoker eventarc.eventReceiver logging.logWriter; do
    gcloud projects add-iam-policy-binding "$GCP_PROJECT_ID" --member="serviceAccount:$sa" --role="roles/$role" --condition=None >/dev/null
  done
  gcloud workflows deploy "$CAP_NAME" --location="$REGION" --project="$GCP_PROJECT_ID" \
    --source="$OPS/spend-cap/workflow.yaml" --service-account="$sa" >/dev/null
  gcloud eventarc triggers describe "$CAP_NAME" --location="$REGION" --project="$GCP_PROJECT_ID" >/dev/null 2>&1 \
    || gcloud eventarc triggers create "$CAP_NAME" --location="$REGION" --project="$GCP_PROJECT_ID" \
      --destination-workflow="$CAP_NAME" --destination-workflow-location="$REGION" \
      --event-filters=type=google.cloud.pubsub.topic.v1.messagePublished \
      --transport-topic="projects/$GCP_PROJECT_ID/topics/$CAP_NAME" --service-account="$sa" >/dev/null
}

ensure_budget() {
  local existing currency
  existing="$(gcloud billing budgets list --billing-project="$GCP_PROJECT_ID" --billing-account="$GCP_BILLING_ACCOUNT" \
    --filter="displayName=osprey-registry" --format='value(name)')"
  currency="$(gcloud billing accounts describe "$GCP_BILLING_ACCOUNT" --format='value(currencyCode)')"
  local args=(--billing-project="$GCP_PROJECT_ID" --billing-account="$GCP_BILLING_ACCOUNT" --budget-amount="$BUDGET$currency"
    --notifications-rule-pubsub-topic="projects/$GCP_PROJECT_ID/topics/$CAP_NAME")
  if [[ -n "$existing" ]]; then
    gcloud billing budgets update "$existing" "${args[@]}" >/dev/null
  else
    gcloud billing budgets create "${args[@]}" --display-name=osprey-registry \
      --filter-projects="projects/$GCP_PROJECT_ID" \
      --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0 >/dev/null
  fi
  log "spend cap $BUDGET $currency/month on $GCP_PROJECT_ID: emails at 50/90/100%, billing unlinked at 100%"
}

# shellcheck source=src/manager/ops/deploy-supabase.sh
source "$OPS/deploy-supabase.sh"

# --- Terraform [PACKAGE-HOSTED-TOPOLOGY] ------------------------------------------------------
# A fresh token from the signed-in gcloud on every call: no separate application-default login to go stale.
tf() { GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)" TF_DATA_DIR="$WORK/terraform" terraform -chdir="$TF_DIR" "$@"; }

tf_init() {
  local bucket="$GCP_PROJECT_ID-osprey-registry-tfstate"
  if ! gcloud storage buckets describe "gs://$bucket" >/dev/null 2>&1; then
    log "creating private versioned state bucket gs://$bucket"
    gcloud storage buckets create "gs://$bucket" --project="$GCP_PROJECT_ID" --location="$REGION" \
      --uniform-bucket-level-access --public-access-prevention
    gcloud storage buckets update "gs://$bucket" --versioning
  fi
  tf init -input=false -reconfigure -lockfile=readonly -backend-config="bucket=$bucket" -backend-config="prefix=$ENV_NAME" >/dev/null
}

tfvars() { # IMAGE
  jq -n --slurpfile s "$WORK/supabase.json" --arg env "$ENV_NAME" --arg project "$GCP_PROJECT_ID" --arg region "$REGION" \
    --arg cfa "$CLOUDFLARE_ACCOUNT_ID" --arg cfz "$CLOUDFLARE_ZONE_ID" \
    --arg api "$(host packages-api)" --arg web "$(host packages)" --arg content "$(host packages-content)" \
    --arg image "$1" '{
      environment:$env, project_id:$project, region:$region,
      cloudflare_account_id:$cfa, cloudflare_zone_id:$cfz,
      api_hostname:$api, website_hostname:$web, content_hostname:$content, image:$image,
      supabase_project_ref:$s[0].ref, supabase_publishable_key:$s[0].publishable_key,
      supabase_pooler_host:$s[0].pooler_host }' > "$WORK/terraform.tfvars.json"
}

image_repo() { printf '%s-docker.pkg.dev/%s/%s' "$REGION" "$GCP_PROJECT_ID" "$NAME"; }

deployed_image() {
  gcloud run services describe "$NAME" --region="$REGION" --project="$GCP_PROJECT_ID" \
    --format='value(spec.template.spec.containers[0].image)' 2>/dev/null || true
}

# The service needs an image before Terraform can create it: create the repository, then build one.
bootstrap_image() {
  log "no Cloud Run service yet: creating the image repository and building the first image"
  tfvars "$(image_repo)/api@sha256:$(printf '0%.0s' $(seq 1 64))"
  tf apply -input=false -auto-approve -var-file="$WORK/terraform.tfvars.json" \
    -target=google_artifact_registry_repository_iam_member.image_build \
    -target='google_storage_bucket_iam_member.build_source["image"]' -target='google_project_iam_member.build_logs["image"]' >&2
  build_image
}

# Cloud Build from a `git archive` of the pinned release commit: the exact committed tree, never uncommitted edits.
build_image() (
  local sha context ref receipt digest paths scratch
  sha="$(git -C "$ROOT" rev-parse --verify "${2:-${RELEASE_SHA:?deploys pin their commit in require_main}}^{commit}")" || die "missing source revision"
  scratch=$(mktemp -d "$WORK/image-build.XXXXXX") || die "image build directory unavailable"
  trap 'rm -rf -- "$scratch"' EXIT
  context="$scratch/context.tar.gz"
  local component=${1:-api} dockerfile=src/manager/ops/Dockerfile
  case "$component" in
    api) local files
      files=$(make -s -C "$ROOT" _registry-hosted-context) && [[ -n "$files" ]] || die "missing API build context"
      read -ra paths <<<"$files" ;;
    migrator) dockerfile+=.migrator; paths=(Makefile "$dockerfile") ;;
    *) die "unknown release image component" ;;
  esac
  ref="$(image_repo)/$component:$sha"
  local config account bucket
  config="$(tf output -json image_build)" || die "image build identity unavailable"
  account="$(jq -er '.account | strings' <<< "$config")"
  bucket="$(jq -er '.bucket | strings' <<< "$config")"
  [[ "$account" == "projects/$GCP_PROJECT_ID/serviceAccounts/registry-$ENV_NAME-image@$GCP_PROJECT_ID.iam.gserviceaccount.com" &&
     "$bucket" == "$GCP_PROJECT_ID-registry-image-source" ]] || die "unexpected image build identity or staging bucket"
  git -C "$ROOT" archive --format=tar.gz --output="$context" "$sha" "${paths[@]}" src/manager/ops/cloudbuild.yaml || die "cannot archive image source"
  git -C "$ROOT" show "$sha:src/manager/ops/cloudbuild.yaml" > "$scratch/cloudbuild.yaml" || die "missing build configuration"
  log "building $ref in Cloud Build"
  receipt=$(gcloud builds submit "$context" --project="$GCP_PROJECT_ID" --region="$REGION" \
    --service-account="$account" --gcs-source-staging-dir="gs://$bucket/source" \
    --config="$scratch/cloudbuild.yaml" --substitutions="_IMAGE=$ref,_SHA=$sha,_DOCKERFILE=$dockerfile" --suppress-logs --format=json) || die "Cloud Build submission failed"
  digest=$(jq -er --arg ref "$ref" 'select(.status == "SUCCESS") | .results.images |
    select(length == 1) | .[0] | select(.name == $ref) | .digest | strings |
    select(test("^sha256:[a-f0-9]{64}$"))' <<< "$receipt") || die "Cloud Build did not return the expected image receipt"
  printf '%s@%s' "${ref%:*}" "$digest"
)

step_infra() {
  [[ -f "$WORK/supabase.json" ]] || step_supabase
  tf_init
  local image; image="$(deployed_image)"
  [[ -n "$image" ]] || image="$(bootstrap_image)"
  tfvars "$image"
  tf apply -input=false -auto-approve -var-file="$WORK/terraform.tfvars.json"
}

# --- GitHub environment the deploy workflow reads ---------------------------------------------
step_github() {
  local env="registry-$ENV_NAME"
  if [[ "$ENV_NAME" == production ]]; then
    jq -nc '{deployment_branch_policy:{protected_branches:false, custom_branch_policies:true}}' \
      | gh api -X PUT "repos/$REPO/environments/$env" --input - >/dev/null
    gh api "repos/$REPO/environments/$env/deployment-branch-policies" --jq '.branch_policies[].name' | grep -qx main \
      || gh api -X POST "repos/$REPO/environments/$env/deployment-branch-policies" -f name=main -f type=branch >/dev/null
  else
    gh api -X PUT "repos/$REPO/environments/$env" >/dev/null
  fi
  gh api -X PUT "repos/$REPO/pages" -f cname="$(host packages)" >/dev/null
  log "GitHub environment $env synced"
}

dispatch() {
  local url run sha
  sha="${RELEASE_SHA:?deploys pin their commit in require_main}"
  url="$(gh workflow run pages.yml --repo "$REPO" --ref main -f expected_sha="$sha")" || die "workflow dispatch failed"
  run="${url##*/}"
  [[ "$run" =~ ^[1-9][0-9]*$ && "$url" == "https://github.com/$REPO/actions/runs/$run" ]] || die "GitHub did not identify the dispatched run"
  log "watching deploy run $run (CI at the exact SHA first)"
  gh run watch "$run" --repo "$REPO" --exit-status >&2
}

# --- Database: schema, migration, restricted logins [PACKAGE-OWNERSHIP-RLS] -------------------
scan_revision() {
  local version
  version="$(tf output -raw scan_agent_version)" || return 1
  [[ "$version" != disabled ]] || return 0
  [[ "$version" =~ ^[1-9][0-9]*$ ]] || die "invalid scanner secret version"
  gcloud secrets versions access "$version" --secret="$NAME-scan-agent" --project="$GCP_PROJECT_ID" |
    jq -er 'if . == {mode: "manual-review"} then .mode
            else select((.configId | test("^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")) and
                   (.agentRevision | test("^sha256:[0-9a-f]{64}$"))) | .configId + "@" + .agentRevision end'
}

revoke_legacy_owner_access() {
  local number member policy has_access
  number="$(gcloud projects describe "$GCP_PROJECT_ID" --format='value(projectNumber)')"
  [[ "$number" =~ ^[0-9]+$ ]] || die "missing GCP project number"
  member="serviceAccount:$number-compute@developer.gserviceaccount.com"
  policy="$(gcloud secrets get-iam-policy "$NAME-db-owner" --project="$GCP_PROJECT_ID" --format=json)"
  has_access="$(jq -r --arg member "$member" 'any(.bindings[]?; .role == "roles/secretmanager.secretAccessor" and
    .condition == null and (.members | index($member) != null))' <<< "$policy")"
  [[ "$has_access" == false ]] && return 0
  [[ "$has_access" == true ]] || die "invalid database owner secret policy"
  gcloud secrets remove-iam-policy-binding "$NAME-db-owner" --project="$GCP_PROJECT_ID" --condition=None \
    --member="$member" --role=roles/secretmanager.secretAccessor >/dev/null
}

migrate_build() {
  local config account bucket
  [[ "$4" =~ ^[1-9][0-9]*$ ]] || die "invalid database owner secret version"
  local prefix
  prefix="$(image_repo)/migrator@sha256:"
  [[ "$5" == "$prefix"* && "${5#"$prefix"}" =~ ^[a-f0-9]{64}$ ]] || die "invalid migration executable image"
  config="$(tf output -json migration_build)"
  account="$(jq -er '.account | strings | select(length>0)' <<< "$config")"
  bucket="$(jq -er '.bucket | strings | select(length>0)' <<< "$config")"
  [[ "$account" == "projects/$GCP_PROJECT_ID/serviceAccounts/registry-$ENV_NAME-migrate@$GCP_PROJECT_ID.iam.gserviceaccount.com" &&
     "$bucket" == "$GCP_PROJECT_ID-registry-migrations" ]] || die "unexpected migration identity or staging bucket"
  revoke_legacy_owner_access
  gcloud builds submit "$1" --project="$GCP_PROJECT_ID" --region="$REGION" --config="$(dirname "$1")/cloudbuild-migrate.yaml" \
    --service-account="$account" --gcs-source-staging-dir="gs://$bucket/source" \
    --substitutions="_HOST=$2,_USER=postgres.$3,_SECRET=$NAME-db-owner,_OWNER_VERSION=$4,_MIGRATOR_IMAGE=$5" >&2
}

owner_connection() { export PGHOST="$1" PGPORT=5432 PGUSER="postgres.$2" PGDATABASE=postgres PGSSLMODE=verify-full PGSSLROOTCERT="$CA" PGCONNECT_TIMEOUT=10; }

# [PACKAGE-SECURITY-SCAN-APPROVAL] The owner appoints a release reviewer by numeric GitHub account ID.
# The account must already have signed in: appointment binds the registry account that sign-in created.
step_reviewer() (
  [[ "${REVIEWER_GITHUB_ID:-}" =~ ^[1-9][0-9]*$ ]] || die "set REVIEWER_GITHUB_ID to the reviewer's numeric GitHub account ID (gh api users/<login> --jq .id)"
  local ref pooler appointed
  ref="$(supabase_ref)" && pooler="$(supabase_pooler "$ref")" || die "cannot resolve registry database"
  owner_connection "$pooler" "$ref"
  local version password
  version="$(owner_version)"
  password="$(owner_password "$version")"
  appointed="$(PGPASSWORD="$password" psql -XAtq -v ON_ERROR_STOP=1 -v issuer="https://$ref.supabase.co/auth/v1" -v github="$REVIEWER_GITHUB_ID" <<'PSQL'
SELECT registry.appoint_release_reviewer(registry.release_reviewer_candidate(:'issuer', :'github'), :'issuer', :'github');
PSQL
)"
  [[ "$appointed" =~ ^[0-9a-f-]{36}$ ]] || die "GitHub account $REVIEWER_GITHUB_ID has no registry account: sign in at /register/ first, then re-run"
  log "GitHub account $REVIEWER_GITHUB_ID is a release reviewer"
)

# [PACKAGE-HOSTED-PUBLISH-CI-COSIGN] The owner seats a signed-in GitHub account in ROSTER_SLOT (1-3) of
# ROSTER_ORG's publication roster (default osprey), replacing whoever held it. Only a seated publisher can give
# a workflow release of that organization its second, passkey principal.
step_roster() (
  [[ "${ROSTER_GITHUB_ID:-}" =~ ^[1-9][0-9]*$ && "${ROSTER_SLOT:-}" =~ ^[1-3]$ ]] || die "set ROSTER_GITHUB_ID (numeric GitHub account ID) and ROSTER_SLOT (1, 2 or 3)"
  local org="${ROSTER_ORG:-osprey}" ref pooler password seated
  [[ "$org" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] || die "invalid ROSTER_ORG"
  ref="$(supabase_ref)" && pooler="$(supabase_pooler "$ref")" || die "cannot resolve registry database"
  owner_connection "$pooler" "$ref"
  password="$(owner_password "$(owner_version)")"
  seated="$(PGPASSWORD="$password" psql -XAtq -v ON_ERROR_STOP=1 -v issuer="https://$ref.supabase.co/auth/v1" -v github="$ROSTER_GITHUB_ID" \
    -v org="$org" -v slot="$ROSTER_SLOT" <<'PSQL'
SELECT registry.appoint_publication_principal(:'org', :'slot'::integer, :'issuer', :'github');
PSQL
)"
  [[ "$seated" =~ ^[0-9a-f-]{36}$ ]] || die "GitHub account $ROSTER_GITHUB_ID not seated: it has no active sign-in, or @$org does not exist"
  log "GitHub account $ROSTER_GITHUB_ID holds @$org publication roster slot $ROSTER_SLOT"
)

# [PACKAGE-OWNERSHIP-RLS] The owner founds PUBLISHER_HANDLE for a signed-in GitHub account as custodian and
# creates PUBLISHER_PACKAGES under it, each with that person as sole admin and publisher. Binding and
# releases stay with the person: every release still needs their passkey and a reviewer's approval.
step_publisher() (
  [[ "${PUBLISHER_GITHUB_ID:-}" =~ ^[1-9][0-9]*$ ]] || die "set PUBLISHER_GITHUB_ID to the custodian's numeric GitHub account ID"
  [[ "${PUBLISHER_HANDLE:-}" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ && -n "${PUBLISHER_NAME:-}" ]] || die "set PUBLISHER_HANDLE and PUBLISHER_NAME"
  local ref pooler password founded
  ref="$(supabase_ref)" && pooler="$(supabase_pooler "$ref")" || die "cannot resolve registry database"
  owner_connection "$pooler" "$ref"
  password="$(owner_password "$(owner_version)")"
  founded="$(PGPASSWORD="$password" psql -XAtq -v ON_ERROR_STOP=1 -v issuer="https://$ref.supabase.co/auth/v1" -v github="$PUBLISHER_GITHUB_ID" \
    -v handle="$PUBLISHER_HANDLE" -v name="$PUBLISHER_NAME" -v packages="${PUBLISHER_PACKAGES:-}" <<'PSQL'
WITH person AS (SELECT registry.release_reviewer_candidate(:'issuer', :'github') AS id),
org AS (SELECT p.id AS person, registry.found_organization(p.id, :'handle', :'name') AS id FROM person p)
SELECT CASE WHEN o.person IS NULL THEN 'unsigned' WHEN o.id IS NULL THEN 'taken'
ELSE o.id || ' ' || count(registry.found_package(o.person, o.id, n)) FILTER (WHERE n IS NOT NULL) END FROM org o
LEFT JOIN unnest(string_to_array(NULLIF(:'packages', ''), ' ')) AS n ON true GROUP BY o.id, o.person;
PSQL
)"
  [[ "$founded" != unsigned ]] || die "@$PUBLISHER_HANDLE not founded: GitHub account $PUBLISHER_GITHUB_ID has no active sign-in"
  [[ "$founded" =~ ^[0-9a-f-]{36}\ [0-9]+$ ]] || die "@$PUBLISHER_HANDLE not founded: another publisher holds the handle"
  log "@$PUBLISHER_HANDLE founded for GitHub account $PUBLISHER_GITHUB_ID with ${founded#* } package(s)"
)

step_database() (
  local ref pooler
  ref="$(supabase_ref)" && pooler="$(supabase_pooler "$ref")" || die "cannot resolve registry database"
  log "applying src/manager/ops/supabase/migrations/schema.yaml in Cloud Build"
  local scratch context version migrator sha
  scratch=$(mktemp -d "$WORK/migration-build.XXXXXX")
  trap 'rm -rf -- "$scratch"' EXIT
  context="$scratch/migrate.tar.gz"
  sha="${RELEASE_SHA:?deploys pin their commit in require_main}"
  migrator="$(build_image migrator "$sha")" || die "migration executable build failed"
  version="$(owner_version)"
  local migration_context paths
  migration_context="$(make -s -C "$ROOT" _registry-migration-context)"
  read -ra paths <<< "$migration_context"
  git -C "$ROOT" archive --format=tar.gz --output="$context" "$sha" "${paths[@]}"
  tar -xOf "$context" src/manager/ops/cloudbuild-migrate.yaml > "$scratch/cloudbuild-migrate.yaml"
  migrate_build "$context" "$pooler" "$ref" "$version" "$migrator"
  # The migration owns every role and grant; a password is the one thing schema.yaml cannot declare.
  # Each travels through the environment and \getenv, never argv.
  local role secret logins password
  logins="$(tf output -json database_logins | jq -er 'select(type == "object" and length > 0) | to_entries[] | "\(.key) \(.value)"')"
  password="$(owner_password "$version")"
  owner_connection "$pooler" "$ref"
  local revision
  revision="$(scan_revision)"
  PGPASSWORD="$password" psql -Xq -v ON_ERROR_STOP=1 -v revision="$revision" <<'PSQL'
SELECT registry.configure_scan_revision(NULLIF(:'revision',''));
PSQL
  while read -r role secret; do
    PGPASSWORD="$password" ROLE_PASSWORD="$secret" psql -X -q -v ON_ERROR_STOP=1 -v role="$role" <<'PSQL'
\getenv secret ROLE_PASSWORD
ALTER ROLE :"role" PASSWORD :'secret';
PSQL
  done <<< "$logins"
  log "schema migrated and restricted logins converged"
)

# --- GitHub App key [PACKAGE-HOSTED-PUBLISH-FLOW] ----------------------------------------------
# The App's private key goes from its downloaded PEM straight into the import-only KMS key; nothing
# else keeps it. deploy.env then names the version (TF_VAR_forge_key_version) for STEP=infra.
step_forge() (
  [[ -f "${FORGE_APP_PEM:-}" ]] || die "set FORGE_APP_PEM to the GitHub App's downloaded private key"
  local scratch key ring job state version
  scratch=$(mktemp -d "$WORK/forge.XXXXXX")
  trap 'rm -rf -- "$scratch"' EXIT
  openssl pkcs8 -topk8 -nocrypt -inform PEM -outform DER -in "$FORGE_APP_PEM" -out "$scratch/key.der" 2>/dev/null || die "unreadable App private key"
  key="$(tf output -raw forge_key)"
  ring="${key%/cryptoKeys/*}"
  [[ "$key" == "projects/$GCP_PROJECT_ID/locations/"*"/keyRings/"*"/cryptoKeys/forge" ]] || die "unexpected forge key $key"
  job="forge-$(date -u +%Y%m%d%H%M%S)"
  job="$ring/importJobs/$job"
  gcloud kms import-jobs create "$job" --import-method=rsa-oaep-3072-sha1-aes-256 --protection-level=software >/dev/null
  for _ in $(seq 1 30); do
    state="$(gcloud kms import-jobs describe "$job" --format='value(state)')"
    [[ "$state" == ACTIVE ]] && break
    sleep 2
  done
  [[ "$state" == ACTIVE ]] || die "KMS import job $job is $state"
  version="$(gcloud kms keys versions import --import-job="$job" --key="$key" \
    --algorithm=rsa-sign-pkcs1-2048-sha256 --target-key-file="$scratch/key.der" --format='value(name)')"
  version="${version##*/}"
  [[ "$version" =~ ^[1-9][0-9]*$ ]] || die "KMS did not return the imported key version"
  log "App key imported as forge version $version: set TF_VAR_forge_key_version=$version in deploy.env, delete $FORGE_APP_PEM, then run STEP=infra"
)

# --- Smoke [PACKAGE-HOSTED-CONFORMANCE] origin row ------------------------------------------------
status() { curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$@" || true; }

step_smoke() {
  "$ROOT/scripts/packages/check-website-release.sh" "https://$(host packages)"
  local api run; api="https://$(host packages-api)"; run="$(gcloud run services describe "$NAME" --region="$REGION" --project="$GCP_PROJECT_ID" --format='value(status.url)')"
  [[ "$run" == https://*.run.app ]] || die "missing Cloud Run service URL"
  local edge direct web
  edge="$(status "$api/v1/packages")"; direct="$(status "$run/v1/packages")"; web="$(status "https://$(host packages)/")"
  log "edge $api/v1/packages → $edge (must be 200)"
  log "direct $run/v1/packages → $direct (must be 403)"
  log "website → $web (must be 200)"
  # [PACKAGE-OWNERSHIP-RLS]: Supabase's Data API never serves the private schema, table or routine.
  local ref key data rpc; ref="$(jq -r .ref "$WORK/supabase.json")"; key="$(jq -r .publishable_key "$WORK/supabase.json")"
  data="$(status -H "apikey: $key" -H 'Accept-Profile: registry' "https://$ref.supabase.co/rest/v1/principals?limit=1")"
  rpc="$(status --head -H "apikey: $key" -H 'Accept-Profile: registry' "https://$ref.supabase.co/rest/v1/rpc/refresh_public_catalog")"
  log "Supabase Data API on the registry schema → table $data, routine $rpc (both must be 406)"
  [[ "$data" == 406 && "$rpc" == 406 ]] || die "the registry schema is exposed through the Supabase Data API"
  [[ "$edge" == 200 ]] && [[ "$direct" == 403 ]] && [[ "$web" == 200 ]] || die "smoke failed"
}

# Operator release of HEAD: image via Cloud Build, Cloud Run rolled to its digest.
step_ship() {
  local image; image="$(build_image)"
  "$ROOT/scripts/packages/roll-registry-image.sh" "$NAME" "$REGION" "$GCP_PROJECT_ID" "$image" >&2
}

# Production takes main's pushed head and nothing else: no feature branch, no unmerged commit, no
# uncommitted file. Every step that changes production passes through here first.
require_main() {
  [[ "$(git rev-parse --abbrev-ref HEAD)" == main ]] || die "deploys run from main only; this checkout is on $(git rev-parse --abbrev-ref HEAD)"
  git fetch -q origin main || die "cannot fetch origin/main"
  [[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || die "deploys run from origin/main's head only; HEAD is $(git rev-parse --short HEAD)"
  [[ -z "$(git status --porcelain)" ]] || die "deploys run from a clean main checkout only"
  # The one commit this deploy ships: later steps never re-read HEAD, so a checkout that moves mid-deploy changes nothing.
  RELEASE_SHA="$(git rev-parse HEAD)"; readonly RELEASE_SHA
}

# Move signed releases along now instead of on the next schedule: one collector run (fetch, freeze, source
# rechecks), then one scanner run (scan, publish approved). Always against deploy.env's project, never gcloud's default.
step_advance() {
  local job
  for job in collect scan; do
    log "running $NAME-$job"
    gcloud run jobs execute "$NAME-$job" --region="$REGION" --project="$GCP_PROJECT_ID" --wait >/dev/null || die "$NAME-$job failed"
  done
}

main() {
  if [[ "$STEP" == smoke || "$STEP" == advance ]]; then
    read_environment
    "step_$STEP"
    return
  fi
  require_main
  load_config
  ensure_project
  ensure_spend_cap
  case "$STEP" in github|database|ship|forge) tf_init ;; esac
  case "$STEP" in
    all|release) step_supabase; step_infra; step_github; step_database; dispatch; step_smoke ;;
    # Straight from this checkout's HEAD, without the GitHub workflow.
    local) step_supabase; step_infra; step_database; step_smoke ;;
    supabase|infra|github|database|reviewer|publisher|roster|ship|forge) "step_$STEP" ;;
    *) die "unknown step $STEP" ;;
  esac
  log "$STEP done"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main; fi
