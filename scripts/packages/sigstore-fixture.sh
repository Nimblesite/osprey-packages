#!/usr/bin/env bash
# A throwaway, test-only Fulcio-style PKI for the workflow-signature tests [PACKAGE-HOSTED-PUBLISH-CI-SIGNATURE].
# Regenerated on every run into target/; never committed. `.hex` files carry DER the Osprey runtime can read.
set -euo pipefail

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

make_leaf() {
  local name=$1 start=20261201000000Z end=20261201001000Z
  local issuer=https://token.actions.githubusercontent.com
  local signer=https://github.com/acme/net/.github/workflows/release.yml@refs/heads/main
  local digest=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  local ref=refs/heads/main repoid=4242 trigger=push
  local ca_cert="$out/intermediate.pem" ca_key="$out/intermediate.key"
  case "$name" in
    good) ;;
    issuer) issuer=https://evil.example ;;
    signer) signer=https://github.com/acme/net/.github/workflows/other.yml@refs/heads/main ;;
    repoid) repoid=9999 ;;
    ref) ref=refs/heads/dev ;;
    digest) digest=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ;;
    trigger) trigger=pull_request_target ;;
    expired) start=20251201000000Z; end=20251201001000Z ;;
    foreign) ca_cert="$out/foreign-root.pem"; ca_key="$out/foreign-root.key" ;;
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
extendedKeyUsage = codeSigning
subjectAltName = URI:https://github.com/acme/net/.github/workflows/release.yml@refs/heads/main
1.3.6.1.4.1.57264.1.8 = ASN1:UTF8String:$issuer
1.3.6.1.4.1.57264.1.9 = ASN1:UTF8String:$signer
1.3.6.1.4.1.57264.1.12 = ASN1:UTF8String:https://github.com/acme/net
1.3.6.1.4.1.57264.1.13 = ASN1:UTF8String:$digest
1.3.6.1.4.1.57264.1.14 = ASN1:UTF8String:$ref
1.3.6.1.4.1.57264.1.15 = ASN1:UTF8String:$repoid
1.3.6.1.4.1.57264.1.20 = ASN1:UTF8String:$trigger
EOF
  openssl ca -batch -notext -config "$ca/leaf.cnf" -extensions leaf_ext \
    -cert "$ca_cert" -keyfile "$ca_key" -in "$ca/$name.csr" \
    -out "$out/leaf-$name.pem" -startdate "$start" -enddate "$end"
}
for name in good issuer signer repoid ref digest trigger expired foreign; do
  make_leaf "$name"
done

payload='DSSEv1 28 application/vnd.osprey.intent 2 {}'
printf '%s' "$payload" > "$out/payload.bin"
printf '%s' "${payload%?}X" > "$out/payload.tampered.bin"
openssl dgst -sha256 -sign "$out/leaf-good.key" -out "$out/payload.good.sig" "$out/payload.bin"

# 1796083260 is 2026-12-01 00:01:00 UTC, leaf-good's start time plus 60 seconds.
openssl verify -attime 1796083260 -CAfile "$out/root.pem" \
  -untrusted "$out/intermediate.pem" "$out/leaf-good.pem"
if openssl verify -attime 1796083260 -CAfile "$out/root.pem" \
  -untrusted "$out/intermediate.pem" "$out/leaf-foreign.pem" >/dev/null 2>&1; then
  echo "foreign leaf unexpectedly verified" >&2; exit 1
fi
openssl x509 -in "$out/leaf-good.pem" -pubkey -noout > "$ca/leaf-good.pub"
openssl dgst -sha256 -verify "$ca/leaf-good.pub" -signature "$out/payload.good.sig" "$out/payload.bin"
if openssl dgst -sha256 -verify "$ca/leaf-good.pub" -signature "$out/payload.good.sig" \
  "$out/payload.tampered.bin" >/dev/null 2>&1; then
  echo "tampered payload unexpectedly verified" >&2; exit 1
fi
for name in good issuer signer repoid ref digest trigger expired foreign; do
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
for name in good issuer signer repoid ref digest trigger expired foreign; do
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
  local name=$1 leaf_name=$2 rekor_key=$3 log_id_hex=$4 int_time=$5 data_file=$6 sig_file=$7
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
  printf '%s' "$set_json" > "$ca/set.json"
  openssl dgst -sha256 -sign "$rekor_key" -out "$ca/set.sig" "$ca/set.json"
  set_sig_b64=$(openssl base64 -A -in "$ca/set.sig")
  printf '{"mediaType":"application/vnd.dev.sigstore.bundle.v0.3+json","verificationMaterial":{"certificate":{"rawBytes":"%s"},"tlogEntries":[{"logIndex":"42","logId":{"keyId":"%s"},"kindVersion":{"kind":"hashedrekord","version":"0.0.1"},"integratedTime":"%s","inclusionPromise":{"signedEntryTimestamp":"%s"},"canonicalizedBody":"%s"}]},"messageSignature":{"messageDigest":{"algorithm":"SHA2_256","digest":"%s"},"signature":"%s"}}\n' \
    "$leaf_b64" "$log_id_b64" "$int_time" "$set_sig_b64" "$body_b64" "$digest_b64" "$sig_b64" > "$out/bundle-$name.json"
}

rekor_id=$(cat "$out/rekor.logid")
foreign_id=$(openssl pkey -pubin -in "$out/foreign-rekor.pub.pem" -outform DER | openssl dgst -sha256 -binary | od -An -tx1 -v | tr -d ' \n')
make_bundle good good "$out/rekor.key" "$rekor_id" 1796083260 "$out/payload.bin" "$out/payload.good.sig"
make_bundle expired-time good "$out/rekor.key" "$rekor_id" 1796083900 "$out/payload.bin" "$out/payload.good.sig"
make_bundle foreign-rekor good "$out/foreign-rekor.key" "$rekor_id" 1796083260 "$out/payload.bin" "$out/payload.good.sig"
make_bundle wrong-logid good "$out/foreign-rekor.key" "$foreign_id" 1796083260 "$out/payload.bin" "$out/payload.good.sig"
make_bundle wrong-hash good "$out/rekor.key" "$rekor_id" 1796083260 "$out/payload.tampered.bin" "$out/payload.good.sig"
make_bundle foreign-leaf foreign "$out/rekor.key" "$rekor_id" 1796083260 "$out/payload.bin" "$out/payload.good.sig"

rm -rf -- "$ca"
printf 'fixture ok\n'
