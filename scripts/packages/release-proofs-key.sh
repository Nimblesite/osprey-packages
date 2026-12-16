#!/usr/bin/env bash
# Deterministic SHA-256 key over every input that affects scripts/packages/prove-release-bytes.sh.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
hash_cmd() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@"
  else
    shasum -a 256 "$@"
  fi
}
{
  printf '%s\n' \
    scripts/osprey-toolchain.sh \
    scripts/packages/prove-release-bytes.sh \
    scripts/packages/proofs/ReleaseBytes.lean \
    scripts/packages/release-proofs-key.sh
  find src/manager/api/hosted src/manager/api/lib src/manager/core \
    -type f \( -name '*.osp' -o -name '*.ospml' -o -name 'osprey.toml' \) \
    -not -path '*/tests/*' -not -path '*/fixtures/*' -not -path '*/blockers/*'
} | LC_ALL=C sort -u | while IFS= read -r path; do
  hash_cmd "$path"
done | hash_cmd | awk '{print $1}'
