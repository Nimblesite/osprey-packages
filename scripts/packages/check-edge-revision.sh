#!/usr/bin/env bash
# Warns when the live Cloudflare Worker is not src/manager/ops/cloudflare/edge.js as checked out (#245)
# [PACKAGE-HOSTED-EDGE]. The Worker ships only through `terraform apply`, never through the Deploy workflow, so a
# route added to edge.js answers 404 in production until an owner applies it. Terraform binds the file's SHA-256 as
# EDGE_REVISION and the Worker sends it back in X-Edge-Revision; a Worker older than that binding sends nothing.
# Usage: check-edge-revision.sh <reply-headers.txt> <edge.js>
set -euo pipefail
headers=${1:?usage: check-edge-revision.sh <reply-headers.txt> <edge.js>}
worker=${2:?usage: check-edge-revision.sh <reply-headers.txt> <edge.js>}
wanted=$(sha256sum "$worker" | cut -d ' ' -f 1)
live=$(tr -d '\r' < "$headers" | tr '[:upper:]' '[:lower:]' | sed -n 's/^x-edge-revision: \([0-9a-f]\{64\}\)$/\1/p' | tail -1)
if [ "$live" = "$wanted" ]; then
  echo "The live edge Worker is the one on this commit ($wanted)."
else
  echo "::warning title=The live edge Worker is not the one on main::It reports '${live:-no revision}', and this commit's edge.js is $wanted. Routes added to edge.js answer 404 until an owner runs terraform apply in src/manager/ops/terraform from a clean main (see src/manager/ops/README.md)."
fi
