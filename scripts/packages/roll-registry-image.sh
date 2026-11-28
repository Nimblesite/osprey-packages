#!/usr/bin/env bash
# [PACKAGE-HOSTED-RELEASE] Apply the same reviewed image to the scanner and listener.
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
# Terraform creates the scanner job only when the scan agent is configured.
if gcloud run jobs describe "$service-scan" --region="$region" --project="$project" >/dev/null 2>&1; then
  gcloud run jobs update "$service-scan" "${options[@]}"
fi
gcloud run services update "$service" "${options[@]}"
