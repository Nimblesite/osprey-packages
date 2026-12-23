#!/bin/sh
# Implements [PACKAGE-HOSTED-DB-POOL]: one local PgBouncer per API instance keeps verified TLS
# connections to the database pooler open, so each psql transaction connects over a private
# Unix socket instead of paying a fresh process + TLS handshake upstream.
#
# registry-pool <upstream pg_service.conf> <root CA> <runtime dir> [command args...]
# Writes <dir>/pgbouncer.ini and <dir>/pg_service.conf (same service names, local socket),
# starts PgBouncer as a daemon, then execs the command. Any malformed entry fails closed.
set -eu
upstream=$1 ca=$2 dir=$3
shift 3
umask 077
mkdir -p "$dir"
chmod 0700 "$dir"
test -r "$upstream" && test -r "$ca"

awk -v dir="$dir" -v ca="$ca" -v pool="$dir/pgbouncer.ini" -v svc="$dir/pg_service.conf" '
  function fail(why) { print "registry-pool: " why > "/dev/stderr"; bad = 1; exit 1 }
  function flush() {
    if (name == "") return
    if (!("dbname" in kv) || !("user" in kv)) fail("service " name " lacks dbname or user")
    line = name " ="
    for (k in kv) line = line " " k "=" kv[k]
    dbs = dbs line "\n"
    services = services "[" name "]\nhost=" dir "\nport=6432\ndbname=" name "\nuser=registry\n"
    count++
    delete kv
  }
  /^[ \t]*($|#)/ { next }
  /^\[[a-z0-9-]+\]$/ { flush(); name = substr($0, 2, length($0) - 2); next }
  /^(host|port|dbname|user|password)=[A-Za-z0-9._\/-]+$/ {
    if (name == "") fail("setting outside a service")
    eq = index($0, "="); kv[substr($0, 1, eq - 1)] = substr($0, eq + 1); next
  }
  { fail("unsupported line " NR) }
  END {
    if (bad) exit 1
    flush()
    if (count == 0) fail("no services")
    printf "[databases]\n%s\n", dbs > pool
    printf "[pgbouncer]\nlisten_addr =\nlisten_port = 6432\nunix_socket_dir = %s\nunix_socket_mode = 0600\n", dir > pool
    printf "pidfile = %s/pgbouncer.pid\nauth_type = any\npool_mode = transaction\n", dir > pool
    printf "default_pool_size = 4\nmin_pool_size = 1\nmax_client_conn = 64\nserver_round_robin = 0\n" > pool
    printf "server_tls_sslmode = verify-full\nserver_tls_ca_file = %s\n", ca > pool
    printf "server_connect_timeout = 5\nserver_login_retry = 1\nquery_wait_timeout = 10\n" > pool
    printf "server_idle_timeout = 0\nserver_lifetime = 3600\nserver_check_delay = 5\nserver_fast_close = 1\n" > pool
    # A connection the network dropped without a word answers nothing: give up on it in 5 s, not when keepalive notices (#251).
    printf "tcp_user_timeout = 5000\n" > pool
    printf "tcp_keepalive = 1\ntcp_keepidle = 30\ntcp_keepintvl = 10\ntcp_keepcnt = 3\n" > pool
    printf "log_connections = 0\nlog_disconnections = 0\n" > pool
    printf "%s", services > svc
  }' "$upstream"

pgbouncer -d -q "$dir/pgbouncer.ini"
if [ "$#" -gt 0 ]; then exec "$@"; fi
