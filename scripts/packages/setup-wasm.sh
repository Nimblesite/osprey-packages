#!/usr/bin/env bash
# lld, the WASI sysroot and Wasmtime, which the registry website build links and renders with. The setup-wasm
# action and .devcontainer/setup.sh run it, so each version is stated once.
set -euo pipefail
WASI_SDK_VERSION=25
WASI_SYSROOT_SHA256=d09c62c18efcddffe4b2fdd8c5830109cc8e36130cdbc9acdc0bd1b204c942bb
WASMTIME_VERSION=27.0.0
WASMTIME_SHA256=74678f6ec49d8b858ca5181d5492b967245f6c072b5763ea14a75eee1ad3c2d7
cache=~/.cache/osprey-wasm; mkdir -p "$cache"
install_lld() {
  if command -v wasm-ld >/dev/null 2>&1; then return 0; fi
  sudo find /etc/apt/sources.list.d -type f ! -name 'ubuntu*' -delete
  sudo apt-get install -y -qq --no-install-recommends lld
}
unpack_wasi() {
  [ ! -d /opt/wasi-sdk/share/wasi-sysroot/lib/wasm32-wasip1 ] || return 0
  [ -f "$cache/wasi-sysroot.tar.gz" ] || curl -fsSL --retry 3 -o "$cache/wasi-sysroot.tar.gz" \
    "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${WASI_SDK_VERSION}/wasi-sysroot-${WASI_SDK_VERSION}.0.tar.gz"
  echo "${WASI_SYSROOT_SHA256}  $cache/wasi-sysroot.tar.gz" | sha256sum --check
  sudo mkdir -p /opt/wasi-sdk/share/wasi-sysroot
  sudo tar -xzf "$cache/wasi-sysroot.tar.gz" -C /opt/wasi-sdk/share/wasi-sysroot --strip-components=1
}
unpack_wasmtime() {
  [ ! -x /opt/wasmtime/wasmtime ] || return 0
  [ -f "$cache/wasmtime.tar.xz" ] || curl -fsSL --retry 3 -o "$cache/wasmtime.tar.xz" \
    "https://github.com/bytecodealliance/wasmtime/releases/download/v${WASMTIME_VERSION}/wasmtime-v${WASMTIME_VERSION}-x86_64-linux.tar.xz"
  echo "${WASMTIME_SHA256}  $cache/wasmtime.tar.xz" | sha256sum --check
  sudo mkdir -p /opt/wasmtime
  sudo tar -xJf "$cache/wasmtime.tar.xz" -C /opt/wasmtime --strip-components=1
}
install_lld & p_lld=$!
unpack_wasi & p_wasi=$!
unpack_wasmtime & p_wt=$!
# `wait a b c` reports only the last one, so a failed checksum would pass unseen.
for p in "$p_lld" "$p_wasi" "$p_wt"; do wait "$p"; done
if [ -n "${GITHUB_ENV:-}" ]; then
  echo "OSPREY_WASI_SYSROOT=/opt/wasi-sdk/share/wasi-sysroot" >> "$GITHUB_ENV"
  echo "/opt/wasmtime" >> "$GITHUB_PATH"
fi
