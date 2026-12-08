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
# A failed worker run is retried at once rather than waiting for the hourly schedule: both workers are
# idempotent, and an approved release goes live without delay [PLAN-PUBLISH-ON-APPROVAL] (#153).
for worker in scan collect; do
  if present "$worker"; then
    gcloud run jobs update "$service-$worker" "${options[@]}" --max-retries=2
  fi
done
# The rollout owns the request timeout too (terraform is not applied here): a 24 MB release takes about a
# minute of one vCPU to verify before it is served (#146), and 512Mi OOM-killed that verification.
# Keep both equal to `timeout` and `memory` in gcp.tf.
gcloud run services update "$service" "${options[@]}" --timeout=90 --memory=2Gi
