#!/usr/bin/env bash
# [CI-LINUX-CLOUD] Installs what this repository's Linux checks need and runs none of them. The Claude cloud
# environment (CLOUD-SETUP.md) and the SessionStart hook in .claude/settings.json run it on Ubuntu 24.04. Finished
# work is skipped, so it is safe to run again. The dev container's image already holds the tools.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
export DEBIAN_FRONTEND=noninteractive

as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo --preserve-env=DEBIAN_FRONTEND,HTTPS_PROXY,HTTP_PROXY,https_proxy,http_proxy "$@"; fi; }
fetch() { curl -fsSL --retry 3 --connect-timeout 20 "$@"; }
ENV_PROFILE=/etc/profile.d/osprey-env.sh
init_shell_env() {
  local rc hook="[ -f $ENV_PROFILE ] && . $ENV_PROFILE"
  [ -f "$ENV_PROFILE" ] || printf '#!/usr/bin/env bash\n' | as_root tee "$ENV_PROFILE" >/dev/null
  as_root chmod 0644 "$ENV_PROFILE"
  for rc in "$HOME/.bashrc" "$HOME/.profile"; do
    if [ ! -f "$rc" ]; then
      printf '%s\n' "$hook" > "$rc"
    elif ! grep -Fqx "$hook" "$rc"; then
      { printf '%s\n' "$hook"; cat "$rc"; } > "$rc.tmp" && mv "$rc.tmp" "$rc"
    fi
  done
  grep -Eq '^BASH_ENV=' /etc/environment 2>/dev/null ||
    printf 'BASH_ENV=%s\n' "$ENV_PROFILE" | as_root tee -a /etc/environment >/dev/null
}
# A variable for this script, Claude's cloud (CLAUDE_ENV_FILE), and Antigravity's cloud shells.
session_env() {
  local line
  export "$1=$2"
  [ -z "${CLAUDE_ENV_FILE:-}" ] || printf 'export %s=%q\n' "$1" "$2" >> "$CLAUDE_ENV_FILE"
  init_shell_env
  line=$(printf 'export %s=%q' "$1" "$2")
  grep -Fqx "$line" "$ENV_PROFILE" || printf '%s\n' "$line" | as_root tee -a "$ENV_PROFILE" >/dev/null
  if [ -n "$2" ] && ! grep -Fqx "$1=$2" /etc/environment 2>/dev/null; then
    as_root sed -i "/^$1=/d" /etc/environment 2>/dev/null || true
    printf '%s=%s\n' "$1" "$2" | as_root tee -a /etc/environment >/dev/null
  fi
}
session_path() {
  local dir=$1 line
  export PATH="$dir:$PATH"
  [ -z "${CLAUDE_ENV_FILE:-}" ] || printf 'export PATH=%q:"%s"\n' "$dir" "\$PATH" >> "$CLAUDE_ENV_FILE"
  init_shell_env
  line=$(printf 'export PATH=%q:"%s"' "$dir" "\$PATH")
  grep -Fqx "$line" "$ENV_PROFILE" || printf '%s\n' "$line" | as_root tee -a "$ENV_PROFILE" >/dev/null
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
  [ -x "$home/bin/node" ] || [ "$(node --version 2>/dev/null | cut -d. -f1)" != v24 ] || return 0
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
# Ubuntu's own elan looks a release up on a github.com page Claude's cloud refuses; the current one asks Lean's server.
lean() {
  local pin scratch home=${ELAN_HOME:-$HOME/.elan}
  pin=$(cat target/osprey/proof-tools/lean-model/lean-toolchain)
  if [ ! -x "$home/bin/elan" ]; then
    scratch=$(mktemp -d)
    fetch -o "$scratch/elan.tar.gz" https://github.com/leanprover/elan/releases/download/v4.5.0/elan-x86_64-unknown-linux-gnu.tar.gz
    echo "797beeb1244d07a6887942f85b32b5c03339c5a69adbb24ffa6ca747eb6bd5e4  $scratch/elan.tar.gz" | sha256sum --check --quiet
    tar -xzf "$scratch/elan.tar.gz" -C "$scratch"
    "$scratch/elan-init" -y --no-modify-path --default-toolchain none
    rm -rf "$scratch"
  fi
  grep -qF "${pin#*:}" <<< "$("$home/bin/elan" toolchain list)" || "$home/bin/elan" toolchain install "$pin"
}

dotnet_10() {
  local version=10.0.405 home=/opt/dotnet scratch
  local sha512=04194d97c08e371b9a91fa0617ad23dc6b228d3f7c776201c01af1433d569f95f3f30c88c6617c3bbc70f54eb8b4c4333a8b02bdb3ec80fb684dce54e2a37da5
  if grep -q '^10\.0\.' <<< "$(dotnet --list-sdks 2>/dev/null)"; then return 0; fi
  if apt-cache show dotnet-sdk-10.0 >/dev/null 2>&1; then
    apt_packages dotnet-sdk-10.0
    return 0
  fi
  if [ ! -x "$home/dotnet" ]; then
    scratch=$(mktemp -d)
    fetch -o "$scratch/dotnet.tar.gz" "https://builds.dotnet.microsoft.com/dotnet/Sdk/$version/dotnet-sdk-$version-linux-x64.tar.gz"
    echo "$sha512  $scratch/dotnet.tar.gz" | sha512sum --check --quiet
    as_root mkdir -p "$home"
    as_root tar -xzf "$scratch/dotnet.tar.gz" -C "$home" --no-same-owner
    rm -rf "$scratch"
  fi
  session_env DOTNET_ROOT "$home"
  session_path "$home"
}

# A cloud machine's edited configuration files stay as they are: a package that would ask about one stops the setup.
printf 'force-confdef\nforce-confold\n' | as_root tee /etc/dpkg/dpkg.cfg.d/keep-configuration >/dev/null

pg_pkg=postgresql
if apt-cache show postgresql-16 >/dev/null 2>&1; then pg_pkg=postgresql-16; fi
apt_packages rsync clang llvm libssl-dev libsqlite3-dev pkg-config git-lfs zstd lld socat sudo unzip ruby shellcheck xxd openssl zlib1g-dev libpq-dev \
  llvm-18 llvm-18-tools mlir-18-tools "$pg_pkg" pgbouncer haproxy
node_24
dotnet_10
session_env LLVM_BIN /usr/lib/llvm-18/bin
session_env OSPREY_WASI_SYSROOT /opt/wasi-sdk/share/wasi-sysroot
pg_bin=$(command -v postgres 2>/dev/null || find /usr/lib/postgresql -maxdepth 3 -name postgres -type f 2>/dev/null | sort -V | tail -n 1 || true)
[ -n "$pg_bin" ] && session_path "$(dirname "$pg_bin")"
make _toolchain

# The rest is independent: run it side by side, and fail when any part fails.
pids=()
uv_tool & pids+=($!)
terraform_pinned & pids+=($!)
scripts/packages/setup-wasm.sh & pids+=($!)
lean & pids+=($!)
browser & pids+=($!)
for pid in "${pids[@]}"; do wait "$pid"; done
session_path /opt/wasmtime
session_path /opt/uv
[ ! -d "${ELAN_HOME:-$HOME/.elan}" ] || { session_env ELAN_HOME "${ELAN_HOME:-$HOME/.elan}"; session_path "${ELAN_HOME:-$HOME/.elan}/bin"; }
