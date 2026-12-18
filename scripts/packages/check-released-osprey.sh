#!/usr/bin/env bash
# [PACKAGE-RELEASED-OSPREY] The build, proof and deployment scripts use releases and registry packages.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
pattern='codeload[.]github[.]com/Nimblesite/osprey([/"[:space:]]|$)|github[.]com[/:]Nimblesite/osprey[.]git|github[.]com/Nimblesite/osprey/(archive|raw)/|raw[.]githubusercontent[.]com/Nimblesite/osprey/|(^|[^[:alnum:]_])(source_commit|--source-commit|OSPREY_PROOF_REPO)([^[:alnum:]_]|$)'
status=0
# The one owner-approved exception: issue-graph.sh fetches Osprey's unpublished @osprey/issue-graph at a
# pinned, hash-checked commit for /docs/issue-graph/ [PACKAGE-ISSUE-GRAPH].
git -C "$root" grep -n -i -E "$pattern" -- Makefile .github scripts src/manager/ops ':!scripts/packages/check-released-osprey.sh' \
  ':!scripts/packages/issue-graph.sh' || status=$?
case "$status" in
  0) echo 'Osprey source references found in build, proof or deployment code. Use released artifacts and registry packages.' >&2; exit 1 ;;
  1) ;;
  *) exit "$status" ;;
esac
