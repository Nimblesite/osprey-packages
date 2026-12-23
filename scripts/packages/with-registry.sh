#!/usr/bin/env bash
# Runs a command that fetches from the hosted registry. osprey-pkg connects straight to it, but a Claude cloud
# session reaches the internet only through HTTPS_PROXY (Nimblesite/osprey#852). There, while the command runs, the
# registry's name points at this machine and socat passes its connections on through the proxy: TLS still ends at the
# registry and every package is still checked against its pinned digest. Anywhere else the command just runs.
# Usage: scripts/packages/with-registry.sh <command> [argument...]
set -euo pipefail
proxy=${HTTPS_PROXY:-${https_proxy:-}}
[[ ${CLAUDE_CODE_REMOTE:-} == true && -n "$proxy" ]] || exec "$@"
registry=packages-api.ospreylang.dev
as_root() { if [[ "$(id -u)" == 0 ]]; then "$@"; else sudo "$@"; fi; }
proxy=${proxy#*://} proxy=${proxy%%/*} auth=
case "$proxy" in *@*) auth=,proxyauth=${proxy%@*} proxy=${proxy##*@} ;; esac
# One at a time: a second run would save the first one's hosts line, and put it back for good. The lock is on the
# hosts file, opened for reading, which every user may do.
exec 9</etc/hosts
flock 9
hosts=$(cat /etc/hosts)
# The relay replaces its subshell, so killing it by process id leaves nothing listening.
as_relay() { if [[ "$(id -u)" == 0 ]]; then exec "$@"; else exec sudo "$@"; fi; }
as_relay socat TCP-LISTEN:443,bind=127.0.0.1,reuseaddr,fork "PROXY:${proxy%:*}:$registry:443,proxyport=${proxy##*:}$auth" 9>&- &
relay=$!
restore() {
  as_root kill "$relay" || true
  printf '%s\n' "$hosts" | as_root tee /etc/hosts >/dev/null
}
trap restore EXIT
printf '%s\n127.0.0.1 %s\n' "$hosts" "$registry" | as_root tee /etc/hosts >/dev/null
sleep 1
"$@" 9>&-
