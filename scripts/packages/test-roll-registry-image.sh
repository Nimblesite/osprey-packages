#!/usr/bin/env bash
# [PACKAGE-HOSTED-RELEASE] Verify the production rollout order with no cloud credentials.
set -eu
root=$(git rev-parse --show-toplevel)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cat > "$scratch/gcloud" <<'MOCK'
#!/usr/bin/env bash
echo "$*" >> "$ROLLOUT_LOG"
case "$2 $3" in
  "jobs describe") [[ "$SCANNER_STATUS" != absent ]] ;;
  "jobs update") [[ "$SCANNER_STATUS" == ok ]] ;;
esac
MOCK
chmod +x "$scratch/gcloud"
export ROLLOUT_LOG="$scratch/calls" PATH="$scratch:$PATH"
image="region-docker.pkg.dev/project/registry/api@sha256:$(printf '%064d' 1)"
roll() { : > "$ROLLOUT_LOG"; SCANNER_STATUS="$1" bash "$root/scripts/packages/roll-registry-image.sh" registry region project "$2"; }
describe() { echo "run jobs describe registry-$1 --region=region --project=project"; }
update() { echo "run jobs update registry-$1 --region=region --project=project --image=$image --quiet"; }
service="run services update registry --region=region --project=project --image=$image --quiet"
roll ok "$image"
printf '%s\n' "$(describe scan)" "$(update scan)" "$(describe collect)" "$(update collect)" "$service" | diff - "$ROLLOUT_LOG"
roll absent "$image"
printf '%s\n' "$(describe scan)" "$(describe collect)" "$service" | diff - "$ROLLOUT_LOG"
if roll failed "$image"; then exit 1; fi
[[ $(wc -l < "$ROLLOUT_LOG") -eq 2 ]]
if roll ok registry.example/repo/api:latest; then exit 1; fi
[[ ! -s "$ROLLOUT_LOG" ]]

wrong_paths=(
  foreign.example/project/registry/api region-docker.pkg.dev/other/registry/api
  other-docker.pkg.dev/project/registry/api region-docker.pkg.dev/project/other/api
  region-docker.pkg.dev/project/registry/nested/api region-docker.pkg.dev/project/registry/api:tag
)
for wrong in "${wrong_paths[@]}"; do
  if roll ok "$wrong@${image##*@}"; then
    echo "Rollout accepted an image outside the configured API image path" >&2; exit 1
  fi
  [[ ! -s "$ROLLOUT_LOG" ]]
done

# The database and scanner mount must consume the same numeric secret version.
(
  source "$root/src/manager/ops/deploy.sh" production database
  GCP_PROJECT_ID=project
  tf() { [[ "$*" == "output -raw scan_agent_version" ]] && echo "$VERSION"; }
  gcloud() {
    [[ "$*" == "secrets versions access 7 --secret=osprey-registry-production-scan-agent --project=project" ]] || return 1
    echo "$SECRET_JSON"
  }
  config_id=11111111-1111-4111-8111-111111111111
  digest="sha256:$(printf '%064d' 1)"
  SECRET_JSON=$(jq -nc --arg id "$config_id" --arg digest "$digest" '{configId:$id,agentRevision:$digest,apiKey:"private-fixture"}')
  [[ "$(VERSION=7 scan_revision)" == "$config_id@$digest" ]]
  [[ -z "$(VERSION=disabled scan_revision)" ]]
  if (VERSION=latest scan_revision); then exit 1; fi
  if VERSION=7 SECRET_JSON='{}' scan_revision; then exit 1; fi
  if VERSION=8 scan_revision; then exit 1; fi
)

# Use the current build's typed result even when a SHA tag already exists.
(
  source "$root/src/manager/ops/deploy.sh" production release
  export WORK="$scratch" REGION=region GCP_PROJECT_ID=project
  ref="$(image_repo)/api:$(git rev-parse HEAD)"
  pin="sha256:$(printf '%064d' 7)"
  image_account=projects/project/serviceAccounts/registry-production-image@project.iam.gserviceaccount.com
  tf() {
    [[ "$*" == "output -json image_build" ]] || return 1
    jq -nc --arg account "$fixture_account" '{account:$account,bucket:"project-registry-image-source"}'
  }
  fixture_account=$image_account
  gcloud() {
    case "$1 $2" in
      'builds submit')
        [[ "$*" == *"--service-account=$image_account"* && "$*" == *"--gcs-source-staging-dir=gs://project-registry-image-source/source"* ]] || return 1
        [[ -s "$3" ]] && cmp "$(dirname "$3")/cloudbuild.yaml" <(git show HEAD:src/manager/ops/cloudbuild.yaml) || return 1
        if [[ "$*" == *"/migrator:"* ]]; then
          [[ "$*" == *"_DOCKERFILE=src/manager/ops/Dockerfile.migrator"* ]] || return 1
          tar -xzOf "$3" src/manager/ops/Dockerfile.migrator | cmp - <(git show HEAD:src/manager/ops/Dockerfile.migrator) || return 1
        fi
        printf '%s' "$result"
        return "$build_status" ;;
      *) echo "Unexpected cloud call: $1 $2" >&2; return 1 ;;
    esac
  }
  receipt() { jq -nc --arg n "$1" --arg d "$2" --arg s "$3" '{status:$s,results:{images:[{name:$n,digest:$d}]}}'; }
  build_status=0
  result=$(receipt "$ref" "$pin" SUCCESS)
  [[ "$(build_image)" == "$(image_repo)/api@$pin" ]]
  result=$(receipt "${ref/\/api:/\/migrator:}" "$pin" SUCCESS)
  [[ "$(build_image migrator)" == "$(image_repo)/migrator@$pin" ]]
  if (build_image >/dev/null); then echo "Accepted cross-component receipt" >&2; exit 1; fi
  rejected=(
    '{}' "$(receipt "$ref" '' SUCCESS)" "$(receipt wrong "$pin" SUCCESS)"
    "$(receipt "$ref" "$pin" FAILURE)" "$(receipt "$ref" "$pin" SUCCESS | jq '.results.images += .results.images')"
  )
  for result in "${rejected[@]}"; do
    if (build_image >/dev/null); then echo "Accepted invalid Cloud Build receipt" >&2; exit 1; fi
  done
  result=$(receipt "$ref" "$pin" SUCCESS)
  fixture_account=projects/project/serviceAccounts/registry-production-migrate@project.iam.gserviceaccount.com
  if (build_image >/dev/null); then echo "Accepted privileged migration identity for the image build" >&2; exit 1; fi
  fixture_account=$image_account
  build_status=1
  if (build_image >/dev/null); then echo "Accepted failed Cloud Build submission" >&2; exit 1; fi
)

# Run the workflow step and its Make target with a local BuildKit exporter.
(
  IMAGE="region-docker.pkg.dev/project/registry/api:$(git rev-parse HEAD)"
  export GCP_REGION=region IMAGE
  export GITHUB_OUTPUT="$scratch/github-output"
  export upstream_sha="${IMAGE##*:}"
  ruby -ryaml -e 'puts YAML.load_file(ARGV.fetch(0)).fetch("jobs").fetch("api").fetch("steps").find { |s| s["id"] == "push" }.fetch("run")' \
    "$root/.github/workflows/pages.yml" > "$scratch/push-step"
  cat > "$scratch/gcloud" <<'MOCK'
#!/usr/bin/env bash
[[ "$*" == "auth configure-docker region-docker.pkg.dev --quiet" ]]
MOCK
  cat > "$scratch/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
[[ "$*" == "buildx build --platform linux/amd64 --push --metadata-file "* ]]
[[ "$*" == *" --label org.opencontainers.image.revision=$upstream_sha --tag $IMAGE -" ]]
[[ "$(git get-tar-commit-id)" == "$upstream_sha" ]]
[[ "$6" == "--metadata-file" ]]
printf '%s' "$EXPORT_RECEIPT" > "$7"
exit "$EXPORT_STATUS"
MOCK
  chmod +x "$scratch/docker"
  export EXPORT_STATUS=0
  export EXPORT_RECEIPT
  pin="sha256:$(printf '%064d' 5)"
  EXPORT_RECEIPT=$(jq -nc --arg d "$pin" '{"containerimage.digest":$d}')
  (cd "$root" && bash -eu "$scratch/push-step")
  [[ "$(cat "$GITHUB_OUTPUT")" == "image=${IMAGE%:*}@$pin" ]]
  for EXPORT_RECEIPT in '{}' '{"containerimage.digest":"tag"}' 'invalid'; do
    : > "$GITHUB_OUTPUT"
    if (cd "$root" && bash -eu "$scratch/push-step"); then exit 1; fi
    [[ ! -s "$GITHUB_OUTPUT" ]]
  done
  EXPORT_STATUS=1
  EXPORT_RECEIPT=$(jq -nc --arg d "$pin" '{"containerimage.digest":$d}')
  if (cd "$root" && bash -eu "$scratch/push-step"); then exit 1; fi
  [[ ! -s "$GITHUB_OUTPUT" ]]
)
