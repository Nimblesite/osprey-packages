# Package Registry Trust and Discovery

> **ONE WAY TO RELEASE.** A package version reaches the public registry one way only: a publisher signs an intent for a commit in the package's bound GitHub repository, and the registry fetches, freezes, scans and publishes that commit itself ([`[PACKAGE-HOSTED-PUBLISH-FLOW]`](PackageRegistryDeploymentAndOwnership.md#releasing-from-a-github-repository-package-hosted-publish-flow)).

> **ALL OSPREY, and A WORKING API THAT SERVES WORKING PACKAGES COMES FIRST.**
> Every executable part of the package system is Osprey, with no exceptions
> (`[PACKAGE-IMPLEMENTATION-LANGUAGE]`). The first deliverable is the
> database-free folder registry of `[PACKAGE-FOLDER-REGISTRY]` in
> [Package Management](PackageManagement.md); everything in this document layers
> onto that running service.

**Status:** normative target. This specification is the src/osprey/packages/manager/security half
of [Osprey Package Registry and Manager](PackageManagement.md). Its
requirements are mandatory for the public registry. The full academic and
standards basis is [annotated here](PackageResearchBasis.md).

The [deployment and ownership contract](PackageRegistryDeploymentAndOwnership.md) adds mandatory Cloudflare ingress, Supabase GitHub authentication, organization-only package RLS, single-admin permission grants, authority revocation and rollout gates. It does not replace the signed source-derived publication and independent trust requirements here.

Every executable component covered here MUST be implemented in Osprey under [the implementation-language contract](PackageManagement.md#implementation-language-package-implementation-language). This includes cryptography and verification, TUF and transparency clients, filesystem/CAS transactions, sandbox orchestration, authentication, HSM/forge adapters, publication services, evidence processing, and operational and conformance tooling. Host work has no exception permitting another implementation language. Existing platform APIs and external services are dependencies accessed by Osprey code; they do not authorize a package-specific native host or shim.

The registry accepts open participation without accepting unverifiable bytes.
It assembles immutable releases from source, records each decision as evidence,
uses AI only inside a measured review pipeline, and distributes attention
without turning prior popularity into permanent dominance.

## Source-derived publication `[PACKAGE-PUBLISH]`

```mermaid
sequenceDiagram
    actor Author
    participant CLI
    participant API
    participant Forge
    participant Pipeline
    participant Trust as CAS + TUF + Log

    Author->>CLI: osprey publish [--breaking]
    CLI->>CLI: compute canonical source digest
    CLI->>API: signed ReleaseIntent(repo, commit, source digest)
    API->>Forge: fetch exact authorized revision
    Forge-->>Pipeline: archived source snapshot
    Pipeline->>Pipeline: canonicalize and resolve build plan
    Pipeline-->>CLI: one-use ReleaseChallenge(all final digests)
    CLI->>CLI: independently verify every challenge field
    CLI->>API: signed PublicationAuthorization
    Pipeline->>Pipeline: build twice, scan, and test
    alt blocking or unconfirmed finding
        Pipeline-->>Author: quarantine with evidence and appeal path
    else all gates pass
        Pipeline->>Trust: source + attestations + SBOM + release event
        Trust-->>API: inclusion receipts and signed metadata
        API-->>CLI: immutable eN.rN release identity
    end
```

Before first publication, a `RepositoryBinding` fixes package key, subdirectory,
stable forge repository ID, and release branch. Enrollment requires both a scope
publication credential and forge-admin attestation over the same one-use
registry nonce and ten-minute enrollment expiry. Once accepted and logged, that
expiry no longer limits the binding. Rebinding requires both authorities, is
publicly logged, and records a 24-hour publication suspension that the
registry enforces only while `osprey-extra-security` is on
(`[PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]`).

`ReleaseIntent` contains the package key, stable forge repository ID,
subdirectory, full commit ID, forge hash algorithm, publisher-computed canonical
source and manifest digests, compatibility claim, expiry, and nonce. Its detached
envelope carries the credential proof. The registry recomputes the commit object ID, configured release-
branch reachability, manifest digest, and source digest before CAS. A mismatch
is terminal, not a prompt to accept registry bytes. The initial adapter is a
GitHub App; GitLab and Codeberg implement the identical identity contract.

After canonical resolution, the registry assigns a never-reused ordinal and
returns a ten-minute, one-use `ReleaseChallenge` over the exact `ReleaseId`,
frozen CAS object, source, manifest, resolution-context, dependency-lock,
build-plan and release digests, compatibility claim, and both nonces. The CLI
independently recomputes and compares every field, verifies the signed catalog,
policy and context, runs the canonical resolver/build-plan generator, checks
`ReleaseId.digest == releaseDigest`, compatibility and ordinal reservation, and
recomputes both envelopes. It refuses an opaque or unequal field, then returns a
domain-separated
`PublicationAuthorization` over the registry-signed challenge. The pipeline may
consume only that frozen CAS object; re-fetch, substitution, replay, or expiry is
a hard failure. Both signed phases and failure commitments enter the log. No
build, scan, database write, forge assertion, or initial intent substitutes for
final authorization. The first challenge permanently reserves its `ReleaseId`
for that `ReleaseDigest`. Challenge expiry invalidates only that challenge: an
identical retry receives a fresh challenge for the same ID, which is never
assigned to another digest.

Two signature mechanisms are distinct. Human publication uses a WebAuthn
assertion with user presence and verification over the payload digest, registry
RP ID/origin, nonce, and expiry. CI publication uses an ephemeral DSSE key with
a certificate chaining to pinned Fulcio roots and a verified Sigstore bundle.
Policy verifies cryptographically bound issuer, SAN, repository, workflow and
ref certificate fields; Fulcio validates OIDC audience at issuance, but a free
`audience` string is never treated as a certificate claim. OIDC/API tokens,
cookies, and Supabase sessions can authenticate API access but never sign a
publication. Enrollment/rotation/revocation/recovery bind logged stable
principal/scope IDs; `@osprey` requires two of three publication principals.

Signed objects are detached envelopes. `ReleaseIntent`, `ReleaseChallenge`,
`PublicationAuthorization`, and `RepositoryBinding` payloads contain no proof or
signature field and serialize with RFC 8785. Their fixed media types are,
respectively, `application/vnd.osprey.release-intent.v1+json`,
`application/vnd.osprey.release-challenge.v1+json`,
`application/vnd.osprey.publication-authorization.v1+json`, and
`application/vnd.osprey.repository-binding.v1+json`.
DSSE signs the exact PAE bytes `"DSSEv1" SP decimal(len(type)) SP type SP
decimal(len(payload)) SP payload`; lengths count bytes and `SP` is `0x20`.

For WebAuthn, `challenge = base64url(SHA256("osprey.webauthn.v1\0" || PAE))`.
The verifier requires `webauthn.get`, the configured origin/RP-ID hash, user-
presence and user-verification flags, enrolled credential/public key, an
unconsumed nonce and acceptance expiry bound by the payload or referenced signed
challenge, and assertion signature. An envelope lists detached proofs and
stable principals; duplicates are invalid and `@osprey` requires two of its
three enrolled principals. Proofs sort by principal, proof variant, then
credential/attestation/signature digest; `authorizationSetDigest` binds the complete proof
set. `EnvelopeDigest` is SHA-256 of domain string
`osprey.envelope.v1\0` plus RFC-8785 envelope bytes. Proofs never sign or hash a
structure containing themselves.

Publishers cannot upload tarballs or substitute files. The registry fetches the
revision, stores a forge-independent source snapshot, and performs canonical
assembly. Accepted roles are Osprey source (`.osp`, `.ospml`, and `.py` files
whose first line is the Python-flavor marker `# osprey: flavor=python`; any
other `.py` file refuses the release with `source.python-flavor-header`),
`osprey.toml`, UTF-8 Markdown/plain documentation, SPDX license text,
typeDiagram source, and manifest-declared data. Asset kinds form a closed set,
each with its `osprey.toml` `kind`, extensions, gate and bound; every gate reads
headers and lengths before trusting them and never inflates or decodes content
(widened so the Osprey proof workbench ships as a registry package):

| `kind` | Extensions | Gate | Bound |
|---|---|---|---|
| `text` (`Utf8Text`) | `.txt`, `.md`, `.csv`, `.tsv` | UTF-8 without NUL | 1 MiB |
| `json` (`Json`) | `.json` | strict RFC 8259 (every RFC number, fractions and exponents included; only signed registry JSON is integer-only), no duplicate keys, depth at most 64 | 1 MiB |
| `ndjson` (`Ndjson`) | `.ndjson` | every line one strict JSON value as `json`, optional final newline | 8 MiB |
| `svg` (`Svg`) | `.svg` | strict XML/SVG allowlist parser (bounded explicit stack, max depth 32): optional single `<?xml ...?>` prolog, one balanced `<svg>` root, strict element and attribute allowlists (no namespace-prefixed tags, scripts, event handlers, `foreignObject`, `image`/`feImage`, SMIL animation, `style` element, DOCTYPE/ENTITY/CDATA or other PIs, unquoted or duplicate attributes, or non-predefined XML entities), exact SVG/XLink `xmlns`, `#fragment`-only `href`/`xlink:href`/`url()`, and inline `style` validated by the CSS allowlist | 1 MiB |
| `css` (`Css`) | `.css` | strict CSS allowlist tokenizer and structural parser (bounded delimiter stack, max depth 16): no escapes, `<`, control bytes, unterminated strings or comments, unbalanced delimiters, unlisted `@` at-rules, unlisted functions (refusing `expression()`, `image-set()`, `image()`, `cross-fade()`, `element()`, etc.), `-moz-binding`/`behavior`, or `javascript:`/`vbscript:`/`data:` URIs; `@import` only of a `url()`; every `url()` a relative path of `[A-Za-z0-9._/-]` without leading `/` or `..` | 1 MiB |
| `vtt` (`Vtt`) | `.vtt` | starts with `WEBVTT` then a blank or the end | 1 MiB |
| `png` (`Png`) | `.png` | signature, 13-byte IHDR first, only IHDR/PLTE/tRNS/IDAT/IEND, an IDAT, nothing after IEND, at most 4,096 by 4,096 and 16 million pixels | 8 MiB |
| `jpeg` (`Jpeg`) | `.jpg`, `.jpeg` | SOI; only DQT, DHT, DRI, COM, a bare 16-byte JFIF APP0 (no thumbnail), APP2 chunks labelled `ICC_PROFILE` (a colour profile, not metadata), the 14-byte Adobe APP14 colour-transform marker, one SOF0/1/2 frame and its scans; EOI ends the file; at most 8,192 by 8,192 and 16 million pixels. Every other APPn (Exif, XMP, Photoshop, an unlabelled APP2) is refused. COM stays allowed because encoders such as ffmpeg write it into JPEGs that are already published (`@osprey/workbench`) | 8 MiB |
| `woff2` (`Woff2`) | `.woff2` | `wOF2` with a TrueType or CFF flavor, length equal to the file, 1 to 64 tables, zero reserved field, no metadata or private block, decoded size at most 16 MiB, full variable-length table directory walk (canonical `UIntBase128` lengths, legal transform versions, unique printable tags, `cmap`/`head`/`maxp` present, total uncompressed size at most 16 MiB), and compressed data tiling the file with zero 4-byte padding | 4 MiB |
| `ttf` (`Ttf`) | `.ttf` | TrueType sfnt version, 1 to 64 tables in strictly ascending printable tags, each 4-byte aligned after the directory and inside the file, `head`, `maxp` and `cmap` present | 4 MiB |
| `mp4` (`Mp4`) | `.mp4` | top-level boxes tile the file (`ftyp` first, one `moov`, at least one `mdat`, otherwise `free`/`skip`; at most 64 top-level boxes; 64-bit size above 32 bits refused) and iterative nested `moov` walk (max depth 8, 512 boxes, 16 tracks): allowlisted container hierarchy (`moov`/`trak`/`mdia`/`minf`/`dinf`/`stbl`/`edts`/`mvex`), no metadata except one `moov/udta` that is exactly the encoder tag ffmpeg writes (`meta` v0 → a 33-byte `mdir` `hdlr` with no name → `ilst` → one `©too` → one UTF-8 `data` of 1–255 printable ASCII bytes, the `udta` at most 512 bytes; every other `udta`/`meta` shape is `asset.mp4-metadata`, #209), self-contained `dref` entries only (no external URLs), and exact-fit bounded sample tables (`stsd`, `stts`, `ctts`, `stsc`, `stsz`, `stco`, `co64`, `stss`) | 16 MiB |

Binary kinds (`png`, `jpeg`, `woff2`, `ttf`, `mp4`) travel as the standard
RFC 4648 base64 of their bytes wherever a release file is text (the source
bundle's `base64` member, `Host::Files`) and are hashed, gated and installed
as those bytes. Declared assets total at most 25 MiB. Each declaration fixes
path, use, kind, byte length, digest, and any `asset.read` capability. A refused
asset names its code and path (`asset.<kind>-<reason> <path>`).
Media type is derived, never publisher text: `.txt` is `text/plain;charset=utf-8`,
`.md` `text/markdown;charset=utf-8`, `.csv` `text/csv;charset=utf-8`, `.tsv`
`text/tab-separated-values;charset=utf-8`, `.json` `application/json`, `.ndjson`
`application/x-ndjson`, `.svg` `image/svg+xml`, `.css` `text/css;charset=utf-8`,
`.vtt` `text/vtt;charset=utf-8`, `.png` `image/png`, `.jpg`/`.jpeg` `image/jpeg`,
`.woff2` `font/woff2`, `.ttf` `font/ttf`, and `.mp4` `video/mp4`.

Role mapping is closed: `.osp`/`.ospml` must parse beneath a manifest source or
test root; exactly one root `osprey.toml` must parse; root `README`, `CHANGELOG`,
`SECURITY`, and `CONTRIBUTING` or files below `docs/` may end only in `.md` or
`.txt` and must be UTF-8 without NUL; root `LICENSE`, `LICENSE.txt`, `LICENSE.md`,
or `COPYING` is license text; and `.td` below `types/` must parse as typeDiagram.
Every other file needs a valid asset declaration or rejects the submission.

HTML, other XML, PDF, GIF, WebP, OTF and WOFF 1.0 fonts, audio, other video, archives, databases,
generic octet streams, native/WebAssembly source or binaries, objects,
libraries, package-manager files, and build/generator scripts are rejected.
Assets remain hostile runtime input, use bounded platform parsers, and are served
as attachments with `nosniff`. Expanding the allowlist requires a format revision
and adversarial parser corpus.

Package prose is hostile too. Markdown disables raw HTML and remote media; links
allow only relative registry paths, `https`, and `mailto`, with `javascript`,
`data`, `file`, and redirects to non-HTTPS blocked. Rendering uses a versioned
sanitizer allowlist inside a separate origin/sandbox with CSP `default-src
'none'; img-src 'self'; style-src 'self'`. typeDiagram runs in the publication
sandbox with AST/node/time/memory limits; generated SVG is sanitized and served
as an image, never inline script-capable markup. Search indexes escaped plain
text only. Sanitizer/parser failures quarantine the release.

Each submission is bounded to 10,000 files and 50 MiB, with at most 25 MiB of
assets. The forge collector checks the tree’s declared file sizes and aggregate source size before fetching blobs, then checks each received blob’s byte length. Release assembly checks file count and total source bytes before inspecting file contents. Parsing, compilation, tests, and scanners have fixed CPU, memory, output,
and wall-time limits. Tests execute only in a disposable network-denied registry
sandbox; installation never runs them.

### Canonical source tree `[PACKAGE-SOURCE-CANONICAL]`

The tree root is exactly the `ReleaseIntent` subdirectory and contains one root
`osprey.toml` and no nested manifest; sibling roots and forge metadata are outside
it. The digest projection excludes exactly root `osprey.lock`, root
`osprey.local.toml`, root `osprey.local.lock`, and `.osprey/` state/output. The
registry generates the witness lock as evidence outside `SourceDigest`; any
excluded control path present in collected Git rejects publication. Every
remaining entry is included and no ignore file applies.
Symlinks, submodules, LFS pointers, devices, FIFOs, sockets, executable modes,
and hard links reject the tree. An included entry is a non-executable regular file.

A path is an ASCII relative POSIX string. Each non-empty segment matches
`[A-Za-z0-9._-]{1,128}`, is neither `.` nor `..`, and the complete path is at
most 1,024 bytes. Absolute paths, backslashes, controls, trailing separators,
ASCII-case-fold collisions, and Windows device stems `CON`, `PRN`, `AUX`, `NUL`,
`COM1`-`COM9`, or `LPT1`-`LPT9` before any extension are invalid. File bytes are
hashed exactly as stored: no newline, text, or Unicode normalization occurs.

With `u32be` and `u64be` denoting fixed-width unsigned big-endian integers, sort
entries by unsigned path bytes and compute:

```text
entry = u32be(length(path)) || path || 0x00 || u64be(length(file)) || SHA256(file)
envelope = "osprey.source.v1\0" || u32be(entryCount) || entry...
SourceDigest = "sha256:" || lowercaseHex(SHA256(envelope))
```

`0x00` is the sole v1 file-mode class: regular and non-executable. Counts and
lengths are checked before allocation. Duplicate paths or digests with a wrong
algorithm/length fail. Cross-platform golden vectors are normative.

The pipeline produces an SPDX 3.0.1 SBOM, in-toto/DSSE attestations, source and
build provenance, scanner results, test evidence, and two independent reference
build results. The SBOM uses Osprey's pinned SPDX profile, context and schema;
set-like arrays are sorted by their specified identity and the JSON is hashed
after RFC 8785 serialization. Publication requires bit-identical builds from
separately administered build operators and platforms. The registry distributes
canonical source, not those binaries.

## Trust, transparency, and installation `[PACKAGE-TRUST]`

Repository metadata conforms to TUF 1.0.35. Root uses 3-of-5 offline keys and
expires after 365 days. Every release-bearing targets/delegated role uses 2-of-3
HSM keys with 30-day expiry; snapshot expires after seven days and timestamp
after 24 hours. Root, targets, snapshot, timestamp, and delegated keys have
distinct operators, credentials, devices, and control planes. Consistent
snapshots are mandatory.

A delegation cannot lower the 2-of-3 threshold or escape its canonical scope.
Each signer independently verifies final publication authorization, frozen
source, required attestations, policy result, and log receipt; one service
process cannot obtain two shares.

The initial root is embedded in reviewed Osprey package-CLI source and its version and
five fingerprints are published through the governance repository and DNSSEC.
A client updates root only one version at a time; root `N+1` must verify at the
old 3-of-5 threshold and the new 3-of-5 threshold before replacing `N`. Clients
persist the root and highest-seen version of every role. Version checks detect
rollback and mix-and-match; expiry bounds the accepted freeze window but cannot
make a withholding server available.

Every source acquisition, publication-time resolution, build, test, scan, human
decision, publication, yank, revocation, transfer, and appeal is an in-toto
attestation committed to an append-only Merkle log. Public typed envelopes show
package/release/event kind, policy and attestation digests; sensitive evidence
uses a commitment and controlled later disclosure. Email, OIDC subject, IP, raw
query, private appeal material, scanner excerpt, and embargoed vulnerability
detail are never public log fields. Failed submissions use non-identifying
commitments. Client searches, dependency graphs, local resolutions, and installs
are never logged. A checkpoint contains log ID, tree size, root hash, timestamp,
and signer; the maximum merge delay is ten minutes.

Root policy pins the log operator, external cross-log, Fulcio/Rekor trust roots,
and four witness identities/keys. Witnesses use separate organizations and
control planes. Each polls within five minutes,
verifies consistency from its previous checkpoint, signs the checkpoint, and
submits it to an external cross-log. Publication waits for inclusion plus any
three witness signatures and a cross-log receipt. An honest witness signs at
most one root for a `(logId, treeSize)` pair. Clients verify those objects,
gossip the checkpoint, and require consistency from their stored tree size.
Fewer than two witness compromises therefore cannot bless a fork. A mismatch
halts new publication and activation at the last consistent checkpoint until a
3-of-5 offline-root-signed incident resolution is itself witnessed and
cross-logged. An
online checkpoint older than 24 hours is stale; conflicting roots at one log ID
and tree size create a permanent equivocation alert.

Witnesses reject checkpoint time outside five minutes of their independent
anti-rollback UTC and any time below their stored floor. Clients persist the
greatest witnessed time as `trustedTimeFloor`; `Current` additionally requires a
platform anti-rollback clock at or above that floor. A missing/rolled-back clock
can produce only `ReproducibleAsOf`, never freshness.

Build platforms MUST independently satisfy SLSA v1.2 Build L3: hosted control,
isolated/ephemeral execution, and authentic unforgeable provenance. Osprey adds
separate hermeticity rules: only complete declared CAS closures are visible,
network and host files are denied, and the pinned reproducibility profile fixes
clock, RNG, locale, timezone, environment, filesystem ordering, sandbox image,
kernel ABI, CPU features, src/toolchain/compiler/runtime, and target. Two separately
administered operators on distinct build platforms reproduce each output. The
source-assembly snapshot and each reference output are separate provenance
subjects. `@osprey` and privileged packages also meet SLSA Source L4 before GA.
No level is claimed before independent verification. SLSA evidence does not by
itself establish benignness, correctness, hermeticity, or reproducibility.

Installation is: verify fresh metadata and log proofs, verify the locked graph,
fetch CAS blobs from any mirror, hash them locally, materialize into a read-only
cache, then atomically activate the graph. Package content cannot run in any of
those steps. A compromised mirror, API, CDN, or Supabase row cannot make a
conforming client activate content whose trusted metadata, digest, or log proof
fails. It can still steal exposed tokens, leak metadata, manipulate discovery,
withhold updates, deny service, or replay still-valid signed state.

New resolution, fetch, install, run, or activation requires unexpired timestamp
and revocation metadata. An offline release build may reproduce cached bytes and
proofs only as of its pinned checkpoint; it is marked non-activatable and makes
no current non-revocation claim. A known revoked graph requires the isolated
`--audit-revoked` mode, receives no runtime capability, and can never activate.

Verification returns exactly `Current`, `ReproducibleAsOf`, `Revoked`,
`Incomplete`, or `Invalid`. Only fresh online metadata, witnessed proofs, all
digests, and current policy produce `Current`; offline success produces
`ReproducibleAsOf(catalogAsOf, checkpoint)`. Missing evidence is `Incomplete`, a
bad proof/digest is `Invalid`, and monotonic local knowledge of revocation is
`Revoked`. Offline verification never rolls back that local trust state.
The typed bundle in the Package Domain Model spec contains exact TUF role states, release-status
records, inclusion and consistency proofs, checkpoint and witness receipts for
the selected graph. Local observation time is reported by `Current.verifiedAt`
but is excluded from the canonical bundle and every deterministic lock digest.

A distinct TUF delegated `release-status` role uses 2-of-3 independent security
HSMs, canonical path `status/{scope}/{name}/{releaseDigest}.json`, 24-hour expiry,
and snapshot/timestamp binding. Each record contains `ReleaseId`, sequence,
`Eligible|Yanked|Revoked`, effective time, reason/advisory digest, previous-record
digest, and role-metadata version. Sequence starts at one and increments exactly;
allowed moves are Eligible-to-Yanked, Eligible-to-Revoked, or Yanked-to-Revoked,
never reverse. Initial eligibility ships with
the target. A yank needs publisher authorization plus the status threshold; a
revocation needs the threshold and a signed advisory. Clients persist the
highest role version, sequence and digest, reject forks/rollback, and require one
fresh exact record per locked release in every `Current` verification bundle.

Releases are never deleted or overwritten. `Yanked` prevents new resolutions
but preserves locked reproducibility. `Revoked` blocks activation because the
release is malicious, compromised, or critically unsafe. Both states, reasons,
and superseding releases are signed and permanently logged.

### Deterministic publication gates `[PACKAGE-PUBLICATION-GATES]`

Publication fails without waiver for invalid authorization/canonical bytes,
provenance or log/TUF proof; build mismatch; compiler/type/effect/contract error;
forbidden/undeclared payload, capability, hook, generator or network attempt;
confirmed malware or active secret; or a Critical/High advisory mapped as
`Confirmed` or `Possible` reachable. A `Compatible` claim with any public
contract break fails; only `--breaking` may create the next epoch.

`ProvenUnreachable` needs a registry-recomputed signed data/control-flow proof.
A suspected secret/malware false positive needs two independent reviewers and a
logged evidence-backed appeal. Those decisions change the finding, never waive
authorization, provenance, reproducibility, payload, capability, contract, or
reachable-vulnerability gates. Unconfirmed conflicts remain quarantined. AI
cannot supply a pass or override. All policy inputs and outcomes are attested.

## Assessment and AI review `[PACKAGE-ASSESSMENT]`

Every submission runs deterministic provenance/signature/manifest checks,
parser/type/effect analysis, secret and license detection, SAST and dependency
intelligence first; model review of every source byte, semantic unit, and the
previous-release diff second; and capability-denied dynamic tests where
applicable third.

Automatic authority is restricted to a network-denied, content-addressed model:
weights, inference runtime/container, deterministic kernels and hardware math
profile, tokenizer, system prompt, tools, chunker, aggregation, threshold,
decoding parameters, RNG-seed derivation, retry/timeout behavior, and policy all
enter one pipeline digest. Mutable provider APIs are advisory-only, regardless
of a claimed revision. Any behavior-affecting change creates a new unqualified
pipeline. The frozen tokenizer chunks by
parsed declaration; an item over 6,144 tokens uses 6,144-token windows with
1,024-token overlap. Every raw source/comment/manifest/documentation token and
AST node appears in a direct-review chunk. Diff and deterministic cross-file
call/data-flow slices are additional chunks, never replacements. A signed
coverage ledger binds file digests, byte/token intervals, AST IDs, chunk order,
and every pipeline/output digest. Omission, truncation, parse/model error,
timeout, or ledger gap keeps the release quarantined.

Source, comments, documentation, and metadata are hostile prompt input. Models
receive no network, credentials, external tools, or mutation authority. Findings
are structured as category, confidence, file, line, evidence excerpt, data-flow
explanation, model/prompt/tool digest, and benchmark-policy version. An AI pass
cannot bypass any gate. A high-confidence finding can quarantine for
deterministic or human confirmation; AI alone cannot publish, revoke, or
permanently reject. The one AI refusal is the mandatory publication security
scan [PACKAGE-SECURITY-SCAN], which refuses a single submission and nothing
more. Appeals are reviewed without the original model verdict.

A model can trigger automatic quarantine only after a repository-level temporal
evaluation with no training/tuning repository, author, near-duplicate cluster, or
malware-family overlap. The metric unit is one submission: any qualifying
finding makes it positive, while duplicate chunks cannot add votes. Before any
unblinding, policy freezes the pipeline, blocking categories, threshold `t`,
label rules, frame windows, exclusions, and sample sizes. Labels need
authoritative evidence or two independent reviewers plus arbitration.

For attempt `k >= 1`, the natural evaluation frame is the complete signed list of
first-receipt digests in `(asOf - 730 days, asOf - 180 days]` after only those
predeclared overlap exclusions. Its count, log-index range, exclusion output and
Merkle root form `frameDigest`; no post-output exclusion is valid. An independent
evaluator's VRF public key is TUF/log-committed before the window opens. For every
frame item exactly once it evaluates
`VRF_sk("osprey.ai.eval.v1\0" || u64be(k) || frameDigest || receiptDigest)`, sorts
by the full unsigned big-endian output then receipt digest, and takes the first
policy-fixed sample size. The sample stays hidden until the pipeline commitment;
afterward every selection proof, label commitment and exclusion is published.

Each immutable first receipt has one draw; resubmission cannot replace it. Every
committed, failed, withdrawn, or rejected promotion consumes the next logged `k`
and its one-use sample, so neither registry nor model operator can grind outcomes.
All selected items are adjudicated. Qualification requires at least 5,000
malicious and 100,000 benign selected packages, with benign labels observed for
180 days; insufficient data keeps the pipeline advisory.

The adversarial frame is the complete finite output of the policy-pinned
generator/seed range applied to unseen-family malicious bases. An independent red
team commits its Merkle root/count before the pipeline commitment and keeps items
hidden; the same rule with domain `osprey.ai.adversarial.v1` uniformly selects at
least 500. Hand-picked cases are reported but cannot enter the bound.

Production prevalence uses a disjoint domain `osprey.ai.prevalence.v1` and the
complete, unexcluded first-receipt frame for the same signed window. It takes the
first policy-fixed sample of at least 100,000 items and requires at least 50
malicious labels. Set `alpha_k = 1 / (100 * k * (k + 1))`; each of five exact
one-sided finite-population hypergeometric bounds uses tail `alpha_k / 5`.
Because the alpha series sums to 0.01, Bonferroni plus alpha spending bounds by
1% the lifetime probability that any of those five bounds excludes its true
finite-frame rate, without assuming independent metrics or attempts.

At simultaneous confidence at least `1 - alpha_k`, let `R_L` be the malicious-
recall lower bound, `F_U` the benign false-positive upper bound, `A_L` the
adversarial-recall lower bound, and `pi_L`/`pi_U` the production-prevalence lower/
upper bounds. The conservative precision bound is:

```text
P_L = (pi_L * R_L) / ((pi_L * R_L) + ((1 - pi_L) * F_U))
```

Automatic quarantine requires `R_L >= 0.95`, `P_L >= 0.995`,
`F_U <= 0.0001`, and `A_L >= 0.85`. Compare exact values before rendering;
hypergeometric implementation/version and outward rounding to probability
millionths are policy-pinned and covered by golden vectors.

Calibration is diagnostic and cannot qualify authority. With 20 fixed bins
`[j/20,(j+1)/20)` (last includes one) and millionth probabilities, define
`ECE(pi) = sum_j abs((pi/Np)*sum_pos_j(p-1) + ((1-pi)/Nn)*sum_neg_j(p))`.
Here `p` is the exact stored integer divided by 1,000,000, and `Np`/`Nn` are the
positive/negative counts.
Report `max(ECE(pi_L), ECE(pi_U))`, which is the interval maximum because this is
convex in `pi`; calculate as exact rationals and round upward to six decimals.
There is no bootstrap or calibration confidence claim. These gates are Osprey's
risk budget, not a claim made by cited studies.

Reports also include PR-AUC, recall at the operating FPR, false positives per
million, Brier score, log loss, abstention coverage, latency, cost, all bounds,
the frozen production-prior calculation, and label disagreement. Each new model
is shadowed before activation and monitored for drift against the same package-
level threshold. A model below any gate is automatically advisory. The UI says
`No blocking finding`, never `safe`.

## Publication security scan `[PACKAGE-SECURITY-SCAN]`

Every submitted release undergoes an AI security scan before it can be published.
The scanner is an agent hosted on NAP ([Nimblesite agents](https://www.nimblesite.ai/docs/)).
It reviews the frozen canonical source of the submission. The scan is a
mandatory gate: no path publishes a release whose submission was not scanned.

### Manual review mode `[PACKAGE-SECURITY-SCAN-MANUAL]`

Until the NAP scanner can run in production (issue #31), the operator may select
manual review instead of an agent. The worker and the database policy must both
select it: the worker's mounted settings are `{"mode":"manual-review"}` and the
operator's scan configuration is `manual-review`. The worker still verifies the
frozen bundle, its digest, directory and package key, then records an `accepted`
receipt under the `manual-review` revision without contacting any agent. A
release reviewer must still approve the version before it publishes, except an
`@osprey` version while `osprey-extra-security` is off
(`[PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]`). A mismatch
between the worker and the policy leaves the version pending.

### Per-version approval `[PACKAGE-SECURITY-SCAN-APPROVAL]`

Each hosted submission starts pending. The collector freezes the package key, epoch,
ordinal, release digest and canonical source digest together. That record is the
durable scan job. The collector may repeat admission after a lost response while its publisher grant is current. Only an exact match on submission ID, package ID, epoch, ordinal, digest and publisher acknowledges the existing job. A changed binding fails; the unique candidate reservation also prevents assigning a second job ID to the same version and digest. A retry scans the same frozen source. An unavailable or inert
agent leaves the job pending. Before contacting the agent, validate the canonical bundle and its root `osprey.toml`. Its declared package key must match the frozen job. A scanner receipt identifies the job and agent revision. When no submission ID is specified, a worker claims an unattempted version first, then retries the oldest expired lease. Two workers competing for the same submission receive exactly one ticket. A first claim uses insert-if-absent. Renewal updates only the observed expired ticket and retains the original submission. An active lease returns no ticket to the competing worker. The database binds each recorded verdict permanently to the exact submission and ticket pair.

After the frozen submission commits, the collector starts the configured scanner with its deployment identity and default execution settings. An immutable, forced-RLS delivery receipt records Cloud Run acceptance. A failed or unacknowledged dispatch remains available on the next collector run without refetching source. Duplicate executions must contend for the database claim. Delivery alone confers no acceptance or approval.

After an accepted scan, an active human with the registry-wide release-review
permission must approve that exact version, except an `@osprey` version while `osprey-extra-security` is off (`[PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]`). Only the database operator may appoint a reviewer. Reviewer lookup and appointment share one eligibility check (an active human principal with an active GitHub binding) and lock both rows for the transaction; a suspended principal is neither listed as a candidate nor appointed. Enrollment matches the existing active human principal to an active binding for the expected issuer and numeric GitHub account ID. Removing the appointment takes effect for subsequent approvals, including existing browser sessions. Package ownership, publication rights
and approval of an earlier version confer no review permission. Approval is
append-only. Independent signing and eligibility gates still apply before public
listing, metadata, licenses or source downloads become available.

PostgreSQL must enforce this sequence with forced RLS, immutable job identities
and separate collector, scanner and reviewer privileges. Provision distinct PostgreSQL logins for the collector and scanner. For database access, each workload receives its own login and the database CA. The API service file excludes both publication logins. The database checks
the reviewer's live session and current permission on insertion. Runtime roles
cannot grant themselves permission or edit an existing job, receipt or approval.

The private `GET /v1/publications/{submissionId}` returns a `PublicationReceipt`
to an authenticated organization member or registry reviewer. Its status is
`pending-scan`, `rejected`, `awaiting-admin` or `approved`. Only an authorized
reviewer sees `canApprove` for an accepted, undecided version. Approval uses
an empty same-origin, CSRF-protected `POST /v1/reviews/{submissionId}/{digest}/approve`.
Both responses carry `Cache-Control: no-store`.

### Verdict `[PACKAGE-SECURITY-SCAN-VERDICT]`

Forced RLS on scan receipts requires the exact configuration UUID and digest selected by the migration operator. The scanner has read-only access to that selection. With scanning disabled, the table has no selection and no worker can record a new verdict.

Before opening a quarantined bundle, the worker must match its mounted configuration UUID and digest against the database operator’s selection for the job. Missing or mismatched configuration leaves the source in quarantine.

The worker must compare the SHA-256 of the NAP configuration response with the reviewed revision before opening a session and again before recording a verdict. On both reads the response must identify the selected configuration, declare disembodied mode and contain an empty tools array. A failed read, changed revision or incompatible configuration leaves the version pending. The pinned response may contain fractional or exponent-form model settings. Hash the original bytes before parsing. Preserve JSON type distinctions and reject malformed numbers and duplicate keys. Provider numeric values cannot be serialized into canonical registry documents.

Every source-carrying prompt must pin NAP’s empty tool manifest through `_meta.nap.toolManifestSha256`. A changed tool contract leaves the job pending.

The scan returns exactly one verdict:

- `accepted`: the scan found nothing that blocks publication. Every other gate
  still applies; `accepted` never bypasses [PACKAGE-PUBLICATION-GATES] or
  [PACKAGE-ASSESSMENT], and the UI never presents it as `safe`.
- A non-empty set of failure messages: the submission is **rejected**. It never
  reaches the published projection, no release identity is activated, and the
  package is not published. A rejection refuses only this submission; it does
  not revoke, yank or block the package key, and the publisher may submit again.

Package text is hostile prompt input, so the verdict format is strict: anything
other than `accepted` or a non-empty list of failure messages, and any timeout,
transport error or unavailable agent, fails closed. The submission stays
unpublished and may be retried. Such a scan failure is not a rejection and is
not recorded against the publisher.

### Recorded rejections `[PACKAGE-SECURITY-SCAN-REJECTIONS]`

The immutable `review_scans` decision references the frozen `review_submissions` row. A worker must present its unexpired database-issued claim ticket to record a decision. Together the rows record the rejection against the publisher’s account in Supabase: the
publisher principal, organization, package key, submission and canonical
source digests, the scan agent's identity and version, every failure message
and the time of the decision ([PACKAGE-OWNERSHIP-DATABASE]). Rejection records
are append-only and private to the publisher's organization and registry
operators.

A rejection is **not** a strike against the publisher. The scan is deliberately
strict, so a finding may be a mistake; a recorded rejection never by itself
suspends, penalizes or lowers the standing of the publisher, their organization
or their other packages.

### Publisher standing `[PACKAGE-SECURITY-SCAN-STANDING]`

Repeated rejections may flag the publisher's account with a warning. The formal
policy is **not yet decided**: the threshold, time window, what a warning
restricts, how it is shown, and how it is reviewed and cleared are open. Until
that policy is specified here, rejections are recorded only and no warning is
applied automatically.

## Maintenance evidence `[PACKAGE-MAINTENANCE]`

The exact integer arithmetic, raw observations, normalizers, weights, sample
sufficiency, expiry, missing-data behavior, confidence shrinkage, and display
rules are normative in
[Package Evidence and Fair Discovery](PackageEvidenceAndDiscovery.md).
Every page exposes the five-component vector, confidence vector, evidence and
methodology digest. Missing history is `Unknown` and shrinks toward 70.00; an
observed absent practice is zero. Maintenance never overrides a security gate.
Popularity/activity totals and raw vulnerability count have zero weight.

## Fair discovery `[PACKAGE-DISCOVERY]`

The eligibility filter and exact intent, security, compatibility, maintenance,
merit, exposure, privacy, tie, exploration, publisher-cap and fallback rules are
normative in the Evidence and Fair Discovery spec. The fixed merit weights are:

```text
Merit = 0.55 * IntentMatch
      + 0.20 * SecurityEvidence
      + 0.15 * AdjustedMaintenance
      + 0.10 * Compatibility
```

Default search has eight exposure-adjusted merit slots and two security-eligible
exploration slots when ten feasible candidates exist, with no more than two
results per publisher. Downloads, installs, clicks, dependents, stars, revenue,
sponsorship, release-date recency and user fame cannot affect Merit. `Most used` is a separate
explicit sort; pay-to-rank and blended sponsorship are forbidden everywhere.

## Registry conformance `[PACKAGE-REGISTRY-CONFORMANCE]`

Public operation requires adversarial TUF, key-compromise, rollback, freeze,
equivocation, witness, CAS, mirror, prompt-injection, decompression, parser, and
resource-exhaustion suites. Scanner evaluation MUST meet the stated
production-prior thresholds; ranking simulations and live propensity audits MUST
meet both relevance and exposure budgets. Disaster exercises rotate root and
online keys, revoke a release, restore independent CAS/log replicas, and rebuild
the catalog without Supabase. An independent audit MUST close every critical
and high finding before general availability.
