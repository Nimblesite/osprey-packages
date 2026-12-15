#!/usr/bin/env bash
# A throwaway, test-only Fulcio-style PKI for the workflow-signature tests [PACKAGE-HOSTED-PUBLISH-CI-SIGNATURE].
# Regenerated on every run into target/; never committed. `.hex` files carry DER the Osprey runtime can read.
set -euo pipefail

make_bundle_json() {
  local out=$1 leaf_name=$2 rekor_key=$3 log_id_hex=$4 int_time=$5 data_file=$6 sig_file=$7 tmp=$8
  local leaf_b64 sig_b64 leaf_pem_b64 data_hash body_json body_b64 set_json set_sig_b64 log_id_b64 digest_b64
  leaf_b64=$(openssl x509 -in "$out/leaf-$leaf_name.pem" -outform DER | openssl base64 -A)
  leaf_pem_b64=$(openssl base64 -A -in "$out/leaf-$leaf_name.pem")
  sig_b64=$(openssl base64 -A -in "$sig_file")
  data_hash=$(openssl dgst -sha256 -binary "$data_file" | od -An -tx1 -v | tr -d ' \n')
  digest_b64=$(openssl dgst -sha256 -binary "$data_file" | openssl base64 -A)
  log_id_b64=$(printf '%s' "$log_id_hex" | xxd -r -p | openssl base64 -A)
  body_json=$(printf '{"apiVersion":"0.0.1","kind":"hashedrekord","spec":{"data":{"hash":{"algorithm":"sha256","value":"%s"}},"signature":{"content":"%s","publicKey":{"content":"%s"}}}}' "$data_hash" "$sig_b64" "$leaf_pem_b64")
  body_b64=$(printf '%s' "$body_json" | openssl base64 -A)
  set_json=$(printf '{"body":"%s","integratedTime":%s,"logID":"%s","logIndex":42}' "$body_b64" "$int_time" "$log_id_hex")
  printf '%s' "$set_json" > "$tmp/set.json"
  openssl dgst -sha256 -sign "$rekor_key" -out "$tmp/set.sig" "$tmp/set.json"
  set_sig_b64=$(openssl base64 -A -in "$tmp/set.sig")
  printf '{"mediaType":"application/vnd.dev.sigstore.bundle.v0.3+json","verificationMaterial":{"certificate":{"rawBytes":"%s"},"tlogEntries":[{"logIndex":"42","logId":{"keyId":"%s"},"kindVersion":{"kind":"hashedrekord","version":"0.0.1"},"integratedTime":"%s","inclusionPromise":{"signedEntryTimestamp":"%s"},"canonicalizedBody":"%s"}]},"messageSignature":{"messageDigest":{"algorithm":"SHA2_256","digest":"%s"},"signature":"%s"}}\n' \
    "$leaf_b64" "$log_id_b64" "$int_time" "$set_sig_b64" "$body_b64" "$digest_b64" "$sig_b64"
}

if [[ "${1:-}" == "--sign" ]]; then
  out=${2:?missing fixture dir} leaf=${3:?missing leaf} pae_b64=${4:?missing pae}
  d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
  printf '%s' "$pae_b64" | openssl base64 -d -A > "$d/pae"
  openssl dgst -sha256 -sign "$out/leaf-$leaf.key" -out "$d/sig" "$d/pae"
  make_bundle_json "$out" "$leaf" "$out/rekor.key" "$(cat "$out/rekor.logid")" 1796083260 "$d/pae" "$d/sig" "$d" | tr -d '\n'
  exit 0
fi

out=${1:-target/sigstore-fixture}
case "$out" in ""|/|//|.|..) echo "unsafe output directory: $out" >&2; exit 2;; esac
rm -rf -- "$out"
ca="$out/.ca"
mkdir -p "$ca/newcerts"
: > "$ca/index.txt"
printf '1000\n' > "$ca/serial"

cat > "$ca/root.cnf" <<EOF
[req]
prompt = no
distinguished_name = dn
[dn]
CN = fixture
[ca]
default_ca = fixture
[fixture]
database = $ca/index.txt
new_certs_dir = $ca/newcerts
serial = $ca/serial
default_md = sha384
policy = policy
[policy]
commonName = supplied
[root_ext]
basicConstraints = critical,CA:true
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always
[intermediate_ext]
basicConstraints = critical,CA:true,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
EOF

make_root() {
  local base=$1 name=$2
  openssl ecparam -name secp384r1 -genkey -noout -out "$out/$base.key"
  openssl req -new -sha384 -key "$out/$base.key" -out "$ca/$base.csr" \
    -subj "/CN=$name" -config "$ca/root.cnf"
  openssl ca -batch -notext -selfsign -config "$ca/root.cnf" -extensions root_ext \
    -keyfile "$out/$base.key" -in "$ca/$base.csr" -out "$out/$base.pem" \
    -startdate 20200101000000Z -enddate 20400101000000Z
}
make_root root fixture-fulcio-root
make_root foreign-root fixture-foreign-root

openssl ecparam -name secp384r1 -genkey -noout -out "$out/intermediate.key"
openssl req -new -sha384 -key "$out/intermediate.key" -out "$ca/intermediate.csr" \
  -subj /CN=fixture-fulcio-intermediate -config "$ca/root.cnf"
openssl ca -batch -notext -config "$ca/root.cnf" -extensions intermediate_ext \
  -cert "$out/root.pem" -keyfile "$out/root.key" -in "$ca/intermediate.csr" \
  -out "$out/intermediate.pem" -startdate 20200101000000Z -enddate 20400101000000Z

leaf_names=(good issuer signer repoid ref digest trigger expired foreign wrong-run wrong-attempt wrong-environment no-invocation no-environment no-codesign)
fixture_run=https://github.com/acme/net/actions/runs/7654/attempts/3
make_leaf() {
  local name=$1 start=20261201000000Z end=20261201001000Z
  local issuer=https://token.actions.githubusercontent.com
  local signer=https://github.com/acme/net/.github/workflows/release.yml@refs/heads/main
  local digest=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  local ref=refs/heads/main repoid=4242 trigger=push
  local invocation=$fixture_run environment=prod eku=codeSigning
  local ca_cert="$out/intermediate.pem" ca_key="$out/intermediate.key"
  case "$name" in
    good) ;;
    issuer) issuer=https://evil.example ;;
    signer) signer=https://github.com/acme/net/.github/workflows/other.yml@refs/heads/main ;;
    repoid) repoid=9999 ;;
    ref) ref=refs/heads/dev ;;
    digest) digest=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ;;
    trigger) trigger=pull_request_target ;;
    wrong-run) invocation=${fixture_run/7654/7655} ;;
    wrong-attempt) invocation=${fixture_run%/*}/4 ;;
    wrong-environment) environment=dev ;;
    no-invocation) invocation='' ;;
    no-environment) environment='' ;;
    expired) start=20251201000000Z; end=20251201001000Z ;;
    foreign) ca_cert="$out/foreign-root.pem"; ca_key="$out/foreign-root.key" ;;
    no-codesign) eku=serverAuth ;;
    *) echo "unknown leaf: $name" >&2; return 2 ;;
  esac
  openssl ecparam -name prime256v1 -genkey -noout -out "$out/leaf-$name.key"
  openssl req -new -sha256 -key "$out/leaf-$name.key" -out "$ca/$name.csr" \
    -subj "/CN=fixture-leaf-$name" -config "$ca/root.cnf"
  cat > "$ca/leaf.cnf" <<EOF
[ca]
default_ca = fixture
[fixture]
database = $ca/index.txt
new_certs_dir = $ca/newcerts
serial = $ca/serial
default_md = sha256
policy = policy
[policy]
commonName = supplied
[leaf_ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = $eku
subjectAltName = URI:https://github.com/acme/net/.github/workflows/release.yml@refs/heads/main
1.3.6.1.4.1.57264.1.8 = ASN1:UTF8String:$issuer
1.3.6.1.4.1.57264.1.9 = ASN1:UTF8String:$signer
1.3.6.1.4.1.57264.1.12 = ASN1:UTF8String:https://github.com/acme/net
1.3.6.1.4.1.57264.1.13 = ASN1:UTF8String:$digest
1.3.6.1.4.1.57264.1.14 = ASN1:UTF8String:$ref
1.3.6.1.4.1.57264.1.15 = ASN1:UTF8String:$repoid
1.3.6.1.4.1.57264.1.20 = ASN1:UTF8String:$trigger
EOF
  if [[ -n "$invocation" ]]; then
    printf '1.3.6.1.4.1.57264.1.21 = ASN1:UTF8String:%s\n' "$invocation" >> "$ca/leaf.cnf"
  fi
  if [[ -n "$environment" ]]; then
    printf '1.3.6.1.4.1.57264.1.23 = ASN1:UTF8String:%s\n' "$environment" >> "$ca/leaf.cnf"
  fi
  openssl ca -batch -notext -config "$ca/leaf.cnf" -extensions leaf_ext \
    -cert "$ca_cert" -keyfile "$ca_key" -in "$ca/$name.csr" \
    -out "$out/leaf-$name.pem" -startdate "$start" -enddate "$end"
}
for name in "${leaf_names[@]}"; do
  make_leaf "$name"
done

payload='DSSEv1 28 application/vnd.osprey.intent 2 {}'
printf '%s' "$payload" > "$out/payload.bin"
printf '%s' "${payload%?}X" > "$out/payload.tampered.bin"
openssl dgst -sha256 -sign "$out/leaf-good.key" -out "$out/payload.good.sig" "$out/payload.bin"

# 1796083260 is 2026-12-01 00:01:00 UTC, leaf-good's start time plus 60 seconds.
openssl verify -no-CAfile -no-CApath -no-CAstore -attime 1796083260 -trusted "$out/root.pem" \
  -untrusted "$out/intermediate.pem" "$out/leaf-good.pem"
openssl x509 -in "$out/leaf-good.pem" -noout -ext extendedKeyUsage | grep -Eq '(^|[[:space:],])Code Signing($|,)'
if openssl verify -no-CAfile -no-CApath -no-CAstore -attime 1796083260 -trusted "$out/root.pem" \
  -untrusted "$out/intermediate.pem" "$out/leaf-foreign.pem" >/dev/null 2>&1; then
  echo "foreign leaf unexpectedly verified" >&2; exit 1
fi
if openssl x509 -in "$out/leaf-no-codesign.pem" -noout -ext extendedKeyUsage | grep -Eq '(^|[[:space:],])Code Signing($|,)'; then
  echo "no-codesign leaf unexpectedly has Code Signing EKU" >&2; exit 1
fi
openssl x509 -in "$out/leaf-good.pem" -pubkey -noout > "$ca/leaf-good.pub"
openssl dgst -sha256 -verify "$ca/leaf-good.pub" -signature "$out/payload.good.sig" "$out/payload.bin"
if openssl dgst -sha256 -verify "$ca/leaf-good.pub" -signature "$out/payload.good.sig" \
  "$out/payload.tampered.bin" >/dev/null 2>&1; then
  echo "tampered payload unexpectedly verified" >&2; exit 1
fi
for name in "${leaf_names[@]}"; do
  case "$name" in
    issuer) expected=https://evil.example ;;
    signer) expected=https://github.com/acme/net/.github/workflows/other.yml@refs/heads/main ;;
    repoid) expected=9999 ;;
    ref) expected=refs/heads/dev ;;
    digest) expected=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ;;
    trigger) expected=pull_request_target ;;
    *) expected=https://token.actions.githubusercontent.com ;;
  esac
  text=$(openssl x509 -in "$out/leaf-$name.pem" -noout -text)
  [[ "$text" == *"$expected"* ]] || { echo "missing extension value for $name" >&2; exit 1; }
done
hex() { od -An -tx1 -v "$1" | tr -d ' \n'; }
for name in "${leaf_names[@]}"; do
  openssl x509 -in "$out/leaf-$name.pem" -outform DER -out "$ca/leaf.der"
  hex "$ca/leaf.der" > "$out/leaf-$name.hex"
done
hex "$out/payload.good.sig" > "$out/payload.good.sig.hex"

# Rekor fixture keys and complete Sigstore v0.3 bundles for Rekor SET + hashedrekord tests.
openssl ecparam -name prime256v1 -genkey -noout -out "$out/rekor.key"
openssl pkey -in "$out/rekor.key" -pubout -out "$out/rekor.pub.pem"
openssl pkey -pubin -in "$out/rekor.pub.pem" -outform DER | openssl dgst -sha256 -binary | od -An -tx1 -v | tr -d ' \n' > "$out/rekor.logid"
openssl ecparam -name prime256v1 -genkey -noout -out "$out/foreign-rekor.key"
openssl pkey -in "$out/foreign-rekor.key" -pubout -out "$out/foreign-rekor.pub.pem"

make_bundle() {
  local name=$1; shift
  make_bundle_json "$out" "$@" "$ca" > "$out/bundle-$name.json"
}

rekor_id=$(cat "$out/rekor.logid")
foreign_id=$(openssl pkey -pubin -in "$out/foreign-rekor.pub.pem" -outform DER | openssl dgst -sha256 -binary | od -An -tx1 -v | tr -d ' \n')
make_bundle good good "$out/rekor.key" "$rekor_id" 1796083260 "$out/payload.bin" "$out/payload.good.sig"
make_bundle expired-time good "$out/rekor.key" "$rekor_id" 1796083900 "$out/payload.bin" "$out/payload.good.sig"
make_bundle foreign-rekor good "$out/foreign-rekor.key" "$rekor_id" 1796083260 "$out/payload.bin" "$out/payload.good.sig"
make_bundle wrong-logid good "$out/foreign-rekor.key" "$foreign_id" 1796083260 "$out/payload.bin" "$out/payload.good.sig"
make_bundle wrong-hash good "$out/rekor.key" "$rekor_id" 1796083260 "$out/payload.tampered.bin" "$out/payload.good.sig"
make_bundle foreign-leaf foreign "$out/rekor.key" "$rekor_id" 1796083260 "$out/payload.bin" "$out/payload.good.sig"

# The release intent a workflow signs [PACKAGE-HOSTED-PUBLISH-CI-SIGNATURE]: canonical JSON, its DSSE PAE and a bundle over it.
intent_type=application/vnd.osprey.release-intent+json
intent='{"branch":"main","commit":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","epoch":1,"intent":"44444444-4444-4444-8444-444444444444","ordinal":2,"package":"@acme/net","packageId":"22222222-2222-4222-8222-222222222222","repositoryId":"4242","subdirectory":"packages/net"}'
printf '%s' "$intent" > "$out/intent.json"
printf 'DSSEv1 %s %s %s %s' "${#intent_type}" "$intent_type" "${#intent}" "$intent" > "$out/intent.pae"
openssl dgst -sha256 -sign "$out/leaf-good.key" -out "$ca/intent.sig" "$out/intent.pae"
make_bundle intent good "$out/rekor.key" "$rekor_id" 1796083260 "$out/intent.pae" "$ca/intent.sig"
for name in wrong-run wrong-attempt wrong-environment no-invocation no-environment; do
  openssl dgst -sha256 -sign "$out/leaf-$name.key" -out "$ca/intent.sig" "$out/intent.pae"
  make_bundle "intent-$name" "$name" "$out/rekor.key" "$rekor_id" 1796083260 "$out/intent.pae" "$ca/intent.sig"
done

# GitHub Actions OIDC fixture [PACKAGE-HOSTED-PUBLISH-CI-IDENTITY]: an RS256 key, its JWKS and one token per claim permutation.
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
openssl genrsa -out "$ca/oidc.key" 2048 2>/dev/null
modulus=$(openssl rsa -in "$ca/oidc.key" -noout -modulus | cut -d= -f2 | xxd -r -p | b64url)
printf '{"keys":[{"kty":"RSA","alg":"RS256","use":"sig","kid":"oidc-fixture","n":"%s","e":"AQAB"}]}' "$modulus" > "$out/oidc-jwks.json"
oidc() {
  local name=$1; shift
  local header='{"alg":"RS256","kid":"oidc-fixture","typ":"JWT"}' iss=https://token.actions.githubusercontent.com
  local aud='"https://packages.example.test"' repoid='"4242"' repo=acme/net workflow=.github/workflows/release.yml
  local ref=refs/heads/main sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa event=push environment='' jti=$name
  local iat=1796083260 nbf=1796083260 exp=1796083560 workflow_claim=workflow_ref extra='' run=7654 attempt=3
  local "$@"
  local claims input
  claims=$(printf '{"iss":"%s","aud":%s,"repository_id":%s,"repository":"%s","%s":"%s/%s@%s","ref":"%s","sha":"%s","event_name":"%s","environment":"%s","run_id":"%s","run_attempt":"%s","jti":"%s","iat":%s,"nbf":%s,"exp":%s%s}' \
    "$iss" "$aud" "$repoid" "$repo" "$workflow_claim" "$repo" "$workflow" "$ref" "$ref" "$sha" "$event" "$environment" "$run" "$attempt" "$jti" "$iat" "$nbf" "$exp" "$extra")
  input="$(printf '%s' "$header" | b64url).$(printf '%s' "$claims" | b64url)"
  printf '%s.%s' "$input" "$(printf '%s' "$input" | openssl dgst -sha256 -sign "$ca/oidc.key" | b64url)" > "$out/oidc-$name.jwt"
}
oidc good
oidc same-job extra=',"job_workflow_ref":"acme/net/.github/workflows/release.yml@refs/heads/main"'
oidc job-only workflow_claim=job_workflow_ref
oidc other-job extra=',"job_workflow_ref":"acme/net/.github/workflows/build.yml@refs/heads/main"'
oidc empty-job extra=',"job_workflow_ref":""'
oidc malformed-job extra=',"job_workflow_ref":null'
oidc no-run run=''
oidc bad-run run=07654
oidc bad-attempt attempt=0
oidc replayed
oidc listed aud='["https://packages.example.test"]'
oidc audience aud='"https://other.example.test"'
oidc issuer iss=https://evil.example
oidc repoid repoid='"0042"'
oidc numeric repoid=4242
oidc sha sha=aaaa
oidc jti jti=''
oidc expired iat=1796082000 nbf=1796082000 exp=1796082300
oidc lifetime exp=1796083861
oidc early iat=1796083400 nbf=1796083400 exp=1796083700
oidc notyet nbf=1796083400
oidc unbounded nbf=0 exp=1796083260
oidc trigger event=pull_request
oidc fork extra=',"head_ref":"feature"'
oidc pull ref=refs/pull/1/merge
oidc workflow workflow=.github/workflows/other.yml
oidc dev ref=refs/heads/dev
oidc stranger repo=evil/net
oidc prod environment=prod
oidc renewed environment=prod
oidc osprey environment=prod
oidc osprey-open environment=prod
oidc revoked
oidc kid header='{"alg":"RS256","kid":"other-key","typ":"JWT"}'
oidc hs256 header='{"alg":"HS256","kid":"oidc-fixture","typ":"JWT"}'
oidc jku header='{"alg":"RS256","kid":"oidc-fixture","jku":"https://evil.example/jwks"}'

rm -rf -- "$ca"
printf 'fixture ok\n'
