#!/usr/bin/env bash
# [PACKAGE-HOSTED-RELEASE] Apply the same reviewed image to configured workers and the listener.
set -euo pipefail
service=${1:?service required}
region=${2:?region required}
project=${3:?project required}
image=${4:?image required}
api="$region-docker.pkg.dev/$project/$service/api"
[[ "${image%@*}" == "$api" && "${image##*@}" =~ ^sha256:[a-f0-9]{64}$ ]] || {
  echo "Expected the configured API image with an immutable SHA-256 digest" >&2; exit 1
}
options=("--region=$region" "--project=$project" "--image=$image" --quiet)
# Enumerate once: permission or transport errors must stop a release, even if jobs are optional.
jobs=$(gcloud run jobs list --region="$region" --project="$project" --format='value(metadata.name)')
present() { grep -Fxq -- "$service-$1" <<< "$jobs"; }
if present collect && ! present scan; then
  echo "The collector requires a configured scanner" >&2
  exit 1
fi
# A staged version's scanner wakes the collector for its source recheck (#193). That needs the scanner's
# invoker binding on the collector, which only `deploy.sh production infra` grants: refuse to roll until it exists,
# so production never runs a scanner that cannot publish.
scan_options=()
if present scan && present collect; then
  scanner=$(gcloud run jobs describe "$service-scan" --region="$region" --project="$project" \
    --format='value(spec.template.spec.template.spec.serviceAccountName)')
  [[ "$scanner" =~ ^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$ ]] || { echo "The scanner job has no service account" >&2; exit 1; }
  gcloud run jobs get-iam-policy "$service-collect" --region="$region" --project="$project" \
    --flatten=bindings --filter=bindings.role=roles/run.invoker --format='value(bindings.members)' | tr ';,' '\n\n' |
    grep -Fxq "serviceAccount:$scanner" || { echo "The scanner cannot wake the collector: apply infra first (#193)" >&2; exit 1; }
  # Keep both equal to the scan job's env and timeout in quarantine.tf.
  scan_options=("--update-env-vars=REGISTRY_COLLECT_RESOURCE=projects/$project/locations/$region/jobs/$service-collect" --task-timeout=600s)
fi
# A failed worker run is retried at once rather than waiting for the hourly schedule: both workers are
# idempotent, and an approved release goes live without delay [PLAN-PUBLISH-ON-APPROVAL] (#153).
if present scan; then
  gcloud run jobs update "$service-scan" "${options[@]}" --max-retries=2 --cpu=2 "${scan_options[@]}"
fi
if present collect; then
  gcloud run jobs update "$service-collect" "${options[@]}" --max-retries=2 --cpu=2
fi
# The rollout owns the request timeout and memory too (terraform is not applied here): a 24 MB release takes
# over 90 s of one vCPU to verify cold (#146), and 512Mi OOM-killed that verification.
# Keep these equal to `timeout`, `memory`, `cpu`, `startup_cpu_boost` and `max_instances` in terraform/.
gcloud run services update "$service" "${options[@]}" --timeout=300 --memory=2Gi --cpu=2 --cpu-boost --max-instances=3
