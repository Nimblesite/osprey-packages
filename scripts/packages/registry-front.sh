#!/bin/sh
# Implements [PACKAGE-HOSTED-LANES]: registry-front <haproxy.cfg> <pid file> <command> [args...]
# Starts the instance's front proxy as a daemon, then execs the command. A refused config stops the instance.
set -eu
config=$1 pid=$2
shift 2
haproxy -c -q -f "$config"
haproxy -D -p "$pid" -f "$config"
exec "$@"
