#!/usr/bin/env bash
# Warns once the public catalog on standard input passes 80% of what publishing allows [PACKAGE-HOSTED-ROUTES-CATALOG].
# It adds up what registry.catalog_has_room adds up. At 100% the next publication is refused; reads go on.
# Given the reply's headers, it also warns when the API left entries out of the catalog because it could not read them.
# Usage: check-catalog-room.sh [headers.txt] < catalog.json
set -euo pipefail
limit=1048576
used=$(jq -es 'if length == 1 and (.[0].packages | type == "array") then .[0] else error("not a catalog") end
  | [.packages[] | (.summary | utf8bytelength) + (.keywords | tojson | utf8bytelength) as $about
     | .releases[] | $about + (.notices | tojson | utf8bytelength) + 1024] | add // 0')
percent=$((used * 100 / limit))
echo "The catalog uses $percent% of its publishing limit ($used of $limit bytes)."
if [ "$percent" -ge 80 ]; then
  echo "::warning title=The package catalog is nearly full::It uses $percent% of its publishing limit. At 100% the registry refuses new releases. Raise the limit in schema.yaml, public_catalog.osp and check-catalog-room.sh together."
fi
left_out=$(tr -d '\r' < "${1:-/dev/null}" | tr '[:upper:]' '[:lower:]' | sed -n 's/^x-registry-catalog-left-out: \([0-9][0-9]*\)$/\1/p' | tail -1)
if [ "${left_out:-0}" -gt 0 ]; then
  echo "::warning title=The package catalog is incomplete::The API left out $left_out entries it cannot read. Its log names each one after 'catalog: left out'."
fi
