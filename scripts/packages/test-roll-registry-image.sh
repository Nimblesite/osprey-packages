#!/usr/bin/env bash
# [PACKAGE-HOSTED-RELEASE] Verify the production rollout order with no cloud credentials.
set -eu
root=$(git rev-parse --show-toplevel)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cat > "$scratch/gcloud" <<'MOCK'
#!/usr/bin/env bash
echo "$*" >> "$ROLLOUT_LOG"
[[ "$2" != jobs || "$SCANNER_STATUS" == ok ]]
MOCK
chmod +x "$scratch/gcloud"
export ROLLOUT_LOG="$scratch/calls" PATH="$scratch:$PATH"
image="region-docker.pkg.dev/project/registry/api@sha256:$(printf '%064d' 1)"
roll() { : > "$ROLLOUT_LOG"; SCANNER_STATUS="$2" bash "$root/scripts/packages/roll-registry-image.sh" registry region project "$1" "$3"; }
roll registry-scan ok "$image"
printf '%s\n' "run jobs update registry-scan --region=region --project=project --image=$image --quiet" "run services update registry --region=region --project=project --image=$image --quiet" | diff - "$ROLLOUT_LOG"
roll disabled ok "$image"
[[ $(wc -l < "$ROLLOUT_LOG") -eq 1 ]]
if roll registry-scan failed "$image"; then exit 1; fi
[[ $(wc -l < "$ROLLOUT_LOG") -eq 1 ]]
for scanner in '' other-job; do
  if roll "$scanner" ok "$image"; then exit 1; fi
  [[ ! -s "$ROLLOUT_LOG" ]]
done
if roll registry-scan ok registry.example/repo/api:latest; then exit 1; fi
[[ ! -s "$ROLLOUT_LOG" ]]

for wrong in "foreign.example/project/registry/api" "region-docker.pkg.dev/other/registry/api"   "other-docker.pkg.dev/project/registry/api" "region-docker.pkg.dev/project/other/api"   "region-docker.pkg.dev/project/registry/nested/api" "region-docker.pkg.dev/project/registry/api:tag"; do
  if roll registry-scan ok "$wrong@${image##*@}"; then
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
