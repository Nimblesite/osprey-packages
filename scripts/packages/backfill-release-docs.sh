#!/usr/bin/env bash
# Backfill per-digest API documentation bundles (<hex>.docs.json) for already-published hosted
# releases using ONLY the pinned released Osprey binary [PACKAGE-RELEASED-OSPREY] (#104).
# Usage:
#   scripts/packages/backfill-release-docs.sh --out target/docs-backfill [--api https://packages-api.ospreylang.dev]
#   scripts/packages/backfill-release-docs.sh --bucket <gcs-bucket> [--api https://packages-api.ospreylang.dev]
set -euo pipefail

api="https://packages-api.ospreylang.dev"
bucket=""
out_dir=""
compiler="target/osprey/osprey"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --api) api="$2"; shift 2 ;;
    --bucket) bucket="$2"; shift 2 ;;
    --out) out_dir="$2"; shift 2 ;;
    --compiler) compiler="$2"; shift 2 ;;
    *) printf 'unknown option: %s\n' "$1" >&2; exit 2 ;;
  esac
done

if [[ -z "$bucket" && -z "$out_dir" ]]; then
  printf 'usage: %s (--bucket <gcs-bucket> | --out <dir>) [--api <url>] [--compiler <path>]\n' "$0" >&2
  exit 2
fi
[[ -x "$compiler" ]] || { printf 'missing compiler: %s (run make _toolchain)\n' "$compiler" >&2; exit 1; }

work=$(mktemp -d "${TMPDIR:-/tmp}/osprey-docs-backfill.XXXXXX")
trap 'rm -rf "$work"' EXIT
[[ -z "$out_dir" ]] || mkdir -p "$out_dir"

curl --fail --silent --show-error --max-time 60 "$api/v1/packages" > "$work/catalog.json"
jq -r '.packages[].releases[].digest' "$work/catalog.json" | sort -u > "$work/digests"

while IFS= read -r digest; do
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || continue
  hex="${digest#sha256:}"
  if [[ -n "$bucket" ]] && gcloud storage ls "gs://$bucket/$hex.docs.json" >/dev/null 2>&1; then
    printf 'skip %s (already exists)\n' "$digest"
    continue
  fi
  src="$work/$hex/src"
  docs="$work/$hex/out"
  mkdir -p "$src"
  curl --fail --silent --show-error --max-time 60 "$api/v1/releases/$digest/source" > "$work/$hex/source.json"
  node -e '
    const fs = require("node:fs"), path = require("node:path");
    const [srcFile, dest] = process.argv.slice(1);
    const bundle = JSON.parse(fs.readFileSync(srcFile, "utf8"));
    for (const f of bundle.files || []) {
      if (f.path.startsWith("/") || f.path.includes("..")) throw Error("unsafe path: " + f.path);
      const out = path.join(dest, f.path);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, f.text ?? f.content ?? "");
    }
  ' "$work/$hex/source.json" "$src"

  if ! "$compiler" --docs "$src" --docs-dir "$docs" --docs-format html --docs-no-builtins >/dev/null 2>&1; then
    printf 'warn %s (osprey --docs failed; skipping)\n' "$digest" >&2
    continue
  fi

  bundle_path="$work/$hex/$hex.docs.json"
  node -e '
    const fs = require("node:fs"), path = require("node:path");
    const [docsDir, outFile] = process.argv.slice(1);
    const allowed = /\.(html|css|js|svg)$/;
    const inlineStart = "</script>\n<script>";
    const inlineEnd = "</script>\n</body>";
    const entries = {};
    let sharedScript = "";
    function walk(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.isFile()) {
          const rel = path.relative(docsDir, full).split(path.sep).join("/");
          if (!allowed.test(rel)) continue;
          let content = fs.readFileSync(full, "utf8");
          if (rel.endsWith(".html") && content.includes(inlineStart) && content.includes(inlineEnd)) {
            const s = content.indexOf(inlineStart);
            const eIdx = content.indexOf(inlineEnd, s + inlineStart.length);
            const script = content.slice(s + inlineStart.length, eIdx);
            if (!sharedScript) sharedScript = script;
            const prefix = rel.includes("/") ? "../" : "";
            content = content.slice(0, s) + "</script>\n<script src=\"" + prefix + "assets/reference.js\"></script>\n</body>" + content.slice(eIdx + inlineEnd.length);
          }
          entries[rel] = content;
        }
      }
    }
    walk(docsDir);
    if (sharedScript) entries["assets/reference.js"] = sharedScript;
    const sorted = Object.fromEntries(Object.keys(entries).sort().map(k => [k, entries[k]]));
    fs.writeFileSync(outFile, JSON.stringify(sorted));
  ' "$docs" "$bundle_path"

  if [[ -n "$out_dir" ]]; then
    cp "$bundle_path" "$out_dir/$hex.docs.json"
    printf 'wrote %s -> %s/%s.docs.json\n' "$digest" "$out_dir" "$hex"
  fi
  if [[ -n "$bucket" ]]; then
    gcloud storage cp --if-generation-match=0 "$bundle_path" "gs://$bucket/$hex.docs.json"
    printf 'uploaded %s -> gs://%s/%s.docs.json\n' "$digest" "$bucket" "$hex"
  fi
done < "$work/digests"
