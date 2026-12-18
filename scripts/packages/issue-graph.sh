#!/usr/bin/env bash
# [PACKAGE-ISSUE-GRAPH] Draws this repository's open-issue graph for /docs/issue-graph/ with
# @osprey/issue-graph, which Osprey keeps unpublished (Nimblesite/osprey#580). Owner-approved
# exception to [PACKAGE-RELEASED-OSPREY]: fetch only the tool's files at one pinned commit, refuse
# them unless their SHA-256 matches, take its dependencies from the registry through osprey-pkg and
# build it with the pinned compiler. Nothing from Osprey is committed here.
# Writes OUT/graph.svg, graph.json, panel.css and issue-graph.js. Needs gh signed in or GH_TOKEN.
# Usage: scripts/packages/issue-graph.sh OUT
set -euo pipefail
commit=0c69d85cde4c26e52f7e86b03362fe357f74280c # v0.44.1
digest=c01d128007d03074e41315664b8b2158ffc59c3a238b9889f3c02ecd6ea476b1
here=$(cd "$(dirname "$0")/../.." && pwd)
out=${1:?output directory required}
tool=src/osprey/packages/issue_graph
site=src/toolchain/website
files=("$tool/osprey.toml" "$tool/src" "$tool/themes" "$tool/LICENSE" "$tool/NOTICE.md"
    "$site/issue-graph/osprey.css" "$site/issue-graph/panel.css" "$site/src/js/issue-graph.js")
work=$(mktemp -d "${TMPDIR:-/tmp}/issue-graph.XXXXXX")
trap 'rm -rf "$work"' EXIT

git -C "$work" init -q
git -C "$work" sparse-checkout set --no-cone "${files[@]/#//}"
git -C "$work" fetch -q --depth 1 --filter=blob:none https://github.com/Nimblesite/osprey.git "$commit"
[[ $(git -C "$work" rev-parse FETCH_HEAD) == "$commit" ]] || { echo "issue-graph: fetched the wrong commit" >&2; exit 1; }
git -C "$work" checkout -q FETCH_HEAD
# Every fetched path and its bytes, in one order on every platform; links and devices are refused.
cd "$work"
[[ -z $(find "${files[@]}" ! -type d ! -type f -print -quit) ]] || { echo "issue-graph: refusing a link or device" >&2; exit 1; }
actual=$(find "${files[@]}" -type f -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256 | shasum -a 256 | cut -c1-64)
[[ $actual == "$digest" ]] || { echo "issue-graph: Osprey files have SHA-256 $actual, expected $digest" >&2; exit 1; }

cd "$tool"
OSPREY="$here/target/osprey/osprey" "$here/target/osprey-pkg" lock >/dev/null
OSPREY="$here/target/osprey/osprey" "$here/target/osprey-pkg" build >/dev/null
mkdir -p "$out"
.osprey/build/issue_graph build --repo Nimblesite/osprey-packages --width 960 --out "$out" \
    --group-labels bug,enhancement,documentation --priority-labels critical --css "$work/$site/issue-graph/osprey.css"
cp "$work/$site/issue-graph/panel.css" "$work/$site/src/js/issue-graph.js" "$out/"
