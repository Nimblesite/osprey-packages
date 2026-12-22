#!/usr/bin/env bash
# [CI-LINUX-CLOUD] Installs what this repository's Linux checks need and runs none of them. The Claude cloud
# environment (CLOUD-SETUP.md) and the SessionStart hook in .claude/settings.json run it on Ubuntu 24.04. Finished
# work is skipped, so it is safe to run again. The dev container's image already holds the tools.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
export DEBIAN_FRONTEND=noninteractive

as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo --preserve-env=DEBIAN_FRONTEND,HTTPS_PROXY,HTTP_PROXY,https_proxy,http_proxy "$@"; fi; }
fetch() { curl -fsSL --retry 3 --connect-timeout 20 "$@"; }
# A variable for the rest of this script and, through CLAUDE_ENV_FILE, for the cloud session.
session_env() {
  export "$1=$2"
  [ -z "${CLAUDE_ENV_FILE:-}" ] || printf 'export %s=%q\n' "$1" "$2" >> "$CLAUDE_ENV_FILE"
}
session_path() {
  export PATH="$1:$PATH"
  [ -z "${CLAUDE_ENV_FILE:-}" ] || printf 'export PATH=%q:"$PATH"\n' "$1" >> "$CLAUDE_ENV_FILE"
}

# Root in the cloud keeps its proxy variables through every `sudo` in the scripts this one calls.
if [ "$(id -u)" = 0 ]; then
  sudo() { "$@"; }
  export -f sudo
fi

apt_packages() {
  local package missing=()
  for package in "$@"; do dpkg -s "$package" >/dev/null 2>&1 || missing+=("$package"); done
  [ "${#missing[@]}" -gt 0 ] || return 0
  as_root apt-get update -qq
  as_root apt-get install -y -qq --no-install-recommends "${missing[@]}" >/dev/null
}

# CI's Node major. The cloud machine keeps it beside its default one.
node_24() {
  local home=/opt/node24 base=https://nodejs.org/dist/latest-v24.x scratch archive
  [ "$(node --version 2>/dev/null | cut -d. -f1)" != v24 ] || return 0
  if [ ! -x "$home/bin/node" ]; then
    scratch=$(mktemp -d)
    fetch -o "$scratch/sums" "$base/SHASUMS256.txt"
    archive=$(sed -n 's/^[0-9a-f]*  \(node-.*-linux-x64\.tar\.xz\)$/\1/p' "$scratch/sums")
    fetch -o "$scratch/$archive" "$base/$archive"
    (cd "$scratch" && grep " $archive\$" sums | sha256sum --check --quiet)
    as_root mkdir -p "$home"
    as_root tar -xJf "$scratch/$archive" -C "$home" --strip-components=1 --no-same-owner
    rm -rf "$scratch"
  fi
  session_path "$home/bin"
}

# The client's integration tests run Python 3.12 through uv, at the version CI pins. The cloud machine has another uv.
uv_tool() {
  local version=0.11.3 home=/opt/uv name=uv-x86_64-unknown-linux-gnu scratch
  if ! grep -q "^uv $version " <<< "$("$home/uv" --version 2>/dev/null) "; then
    scratch=$(mktemp -d)
    fetch -o "$scratch/uv.tar.gz" "https://github.com/astral-sh/uv/releases/download/$version/$name.tar.gz"
    echo "c0f3236f146e55472663cfbcc9be3042a9f1092275bbe3fe2a56a6cbfd3da5ce  $scratch/uv.tar.gz" | sha256sum --check --quiet
    as_root mkdir -p "$home"
    as_root tar -xzf "$scratch/uv.tar.gz" -C "$home" --strip-components=1 --no-same-owner
    rm -rf "$scratch"
  fi
  "$home/uv" python install 3.12
}

# Terraform at the version .github/workflows/ci.yml pins.
terraform_pinned() {
  local version scratch name
  version=$(sed -n 's/^ *terraform_version: \([0-9.]*\)$/\1/p' .github/workflows/ci.yml)
  ! grep -qx "Terraform v$version" <<< "$(terraform version 2>/dev/null)" || return 0
  scratch=$(mktemp -d) name=terraform_${version}_linux_amd64.zip
  fetch -o "$scratch/$name" "https://releases.hashicorp.com/terraform/$version/$name"
  fetch -o "$scratch/sums" "https://releases.hashicorp.com/terraform/$version/terraform_${version}_SHA256SUMS"
  (cd "$scratch" && grep " $name\$" sums | sha256sum --check --quiet)
  as_root unzip -qo "$scratch/$name" terraform -d /usr/local/bin
  rm -rf "$scratch"
}

browser() {
  [ scripts/node_modules/.package-lock.json -nt scripts/package-lock.json ] || npm ci --prefix scripts --no-audit --no-fund
  [ -x "$(cd scripts && node -p 'require("playwright").chromium.executablePath()')" ] ||
    npx --prefix scripts playwright install --with-deps chromium
}
lean() {
  local pin
  pin=$(cat target/osprey/proof-tools/lean-model/lean-toolchain)
  grep -qF "${pin#*:}" <<< "$(elan toolchain list)" || elan toolchain install "$pin"
}

# A cloud machine's edited configuration files stay as they are: a package that would ask about one stops the setup.
printf 'force-confdef\nforce-confold\n' | as_root tee /etc/dpkg/dpkg.cfg.d/keep-configuration >/dev/null

apt_packages rsync clang llvm libssl-dev libsqlite3-dev pkg-config git-lfs zstd lld socat sudo unzip ruby shellcheck xxd openssl zlib1g-dev libpq-dev dotnet-sdk-10.0 \
  llvm-18 llvm-18-tools mlir-18-tools postgresql-16 pgbouncer haproxy
command -v elan >/dev/null || apt_packages elan
node_24
session_env LLVM_BIN /usr/lib/llvm-18/bin
session_env OSPREY_WASI_SYSROOT /opt/wasi-sdk/share/wasi-sysroot
session_path /opt/wasmtime
session_path /opt/uv
session_path /usr/lib/postgresql/16/bin
make _toolchain

# The rest is independent: run it side by side, and fail when any part fails.
pids=()
uv_tool & pids+=($!)
terraform_pinned & pids+=($!)
scripts/packages/setup-wasm.sh & pids+=($!)
lean & pids+=($!)
browser & pids+=($!)
for pid in "${pids[@]}"; do wait "$pid"; done
