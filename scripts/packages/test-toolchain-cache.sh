#!/usr/bin/env bash
# [PACKAGE-HOSTED-RELEASE] A local cache marker cannot vouch for modified inputs.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
cp -R "${1:-$root/target/osprey}" "$work/installed"
verify() { "$root/scripts/osprey-toolchain.sh" --verify-only "$work/installed"; }
verify
runtime="$work/installed/libfiber_runtime_arc.a"
mv "$runtime" "$work/original"
printf 'changed' > "$runtime"
if verify; then echo "Accepted changed runtime" >&2; exit 1; fi
mv "$work/original" "$runtime"
touch "$work/installed/unreviewed.osp"
if verify; then echo "Accepted extra package source" >&2; exit 1; fi
rm "$work/installed/unreviewed.osp"
ln -s "$runtime" "$work/installed/runtime-link"
if verify; then echo "Accepted unexpected link" >&2; exit 1; fi
rm "$work/installed/runtime-link"
verify

# A new release can have matching digests and still violate the host-only distribution rule.
mkdir -p "$work/installed/examples"
printf 'fn main() = 0\n' > "$work/installed/examples/example.osp"
trusted_tree=$(
    cd "$work/installed"
    if command -v shasum >/dev/null; then hash=(shasum -b -a 256); else hash=(sha256sum -b); fi
    find . -type f ! -path './.release' -exec "${hash[@]}" {} + | LC_ALL=C sort | "${hash[@]}" | cut -d' ' -f1
)
sed -E "s/tree=[a-f0-9]{64}/tree=$trusted_tree/" "$root/scripts/osprey-toolchain.sh" > "$work/toolchain"
if bash "$work/toolchain" --verify-only "$work/installed"; then
    echo "Accepted source in a compiler tree with a matching digest" >&2
    exit 1
fi
rm "$work/installed/examples/example.osp"
verify

marker=$(cat "$work/installed/.release")
archive_root="osprey-${marker#v}"
archive_root=${archive_root%-${marker##*-}}
mkdir "$work/$archive_root" "$work/bin"
printf 'fixture host\n' > "$work/$archive_root/osprey"
printf 'fn main() = 0\n' > "$work/$archive_root/fixture.ospml"
tar -czf "$work/host.tar.gz" -C "$work" "$archive_root"
if command -v shasum >/dev/null; then
    fixture_digest=$(shasum -a 256 "$work/host.tar.gz")
else
    fixture_digest=$(sha256sum "$work/host.tar.gz")
fi
sed -E "s/sha=[a-f0-9]{64}/sha=${fixture_digest%% *}/" "$root/scripts/osprey-toolchain.sh" > "$work/download-toolchain"
cat > "$work/bin/curl" <<'MOCK'
#!/usr/bin/env bash
while (($#)); do
    if [[ $1 == -o ]]; then cp "$FIXTURE_ARCHIVE" "$2"; exit; fi
    shift
done
exit 1
MOCK
cat > "$work/bin/tar" <<'MOCK'
#!/usr/bin/env bash
if [[ $1 == -xzf ]]; then touch "$FIXTURE_EXTRACTED"; fi
exec "$FIXTURE_TAR" "$@"
MOCK
chmod +x "$work/bin/curl" "$work/bin/tar"
if PATH="$work/bin:$PATH" FIXTURE_ARCHIVE="$work/host.tar.gz" FIXTURE_EXTRACTED="$work/extracted" \
    FIXTURE_TAR="$(command -v tar)" bash "$work/download-toolchain" "$work/installed"; then
    echo "Accepted a digest-pinned archive containing Osprey source" >&2; exit 1
fi
[[ ! -e "$work/extracted" ]] || { echo "Unpacked a source-bearing host archive" >&2; exit 1; }
verify

verify_members() { "$root/scripts/osprey-toolchain.sh" --verify-host-paths; }
printf '%s\n' compiler/osprey compiler/libosprey_runtime.a compiler/wasi-shim.mjs compiler/proofs/Measure.lean | verify_members
for member in compiler/example.osp compiler/host/entry.ospml compiler/EXAMPLE.OSP compiler/osprey.toml compiler/@osprey/native/LICENSE; do
    if printf '%s\n' compiler/osprey "$member" | verify_members; then
        printf 'Accepted package input in host archive: %s\n' "$member" >&2
        exit 1
    fi
done
