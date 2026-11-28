# Registry security findings

## Scanner and API rollout trusted an image tag after the build

**Supply-chain integrity · [PACKAGE-HOSTED-RELEASE].** The operator accepted any existing image tagged with the commit SHA. The workflow resolved that mutable tag after the push. The rollout also accepted a digest on an unrelated repository in the offline regression. Both release paths now take the digest directly from the current build receipt and require the environment’s exact API image path. Terraform enforces the same path. The operator’s new Artifact Registry writer grant is scoped to the repository. Previously granted project-wide IAM permissions and live production rollout remain unverified.

## Frozen versions could wait indefinitely for the scanner

**Availability · [PACKAGE-SECURITY-SCAN-VERDICT].** The native collector returned success after freezing the submission without requesting a scanner execution. It now starts the configured Cloud Run job and records the accepted dispatch under forced RLS. A failed call leaves the submission pending. The local publication journey retried with GitHub unavailable and reached the same version without refetching source. The Cloud Run transport was tested with fixtures; the production collector and authenticated provider handoff remain unverified.

## Valid scanner configurations could leave every version pending

**Availability · [PACKAGE-SECURITY-SCAN-VERDICT].** NAP defaults model temperature to 0.7. The scanner hashed the correct configuration bytes but then parsed the response as integer-only release JSON. The ARC regression failed before a verdict could be recorded. The configuration reader now validates JSON fractions and exponents, preserves numeric spelling, and verifies the original response bytes on both revision checks. Release documents and the verdict still use the strict registry parser. Disposable PostgreSQL exercised accepted, rejected and retryable scans with fractional model settings.

## Production release page is unavailable

**Open · [PACKAGE-HOSTED-PUBLISH-FLOW].** On 2026-11-29 (Melbourne), HTTPS GET returned 200 at `https://packages.ospreylang.dev/` and 404 at `/release/`. The singular hostname `package.ospreylang.dev` failed DNS resolution from the same machine. The release journey passed against disposable PostgreSQL with fixture GitHub identities. Authenticated production publication remains unverified.

## Repository binding relies on the API for GitHub authority

**Open · [PACKAGE-HOSTED-PUBLISH-FLOW].** `HostedLogin.bound` checks GitHub repository administration. The table insert policy verifies an active registry package administrator and session but lacks an independently issued GitHub verification record for the same repository and principal. The disposable database accepted the valid branch controls without contacting GitHub. A collector regression confirmed it fetched source after GitHub administration had been withdrawn. The collector now checks the exact binding account and repository with GitHub before reading source. RLS ties the stored account to the binding administrator’s authenticated session. A missing account, denial or provider outage leaves the version uncollected. Independently issued evidence at initial table insertion remains open. Production exposure remains unverified.

## The registry could permanently bind a package to an invalid branch

**Availability · [PACKAGE-HOSTED-PUBLISH-FLOW].** Disposable PostgreSQL accepted `/main` in the one-time repository binding. The API and table also admitted malformed components, leaving collection unable to resolve the intended branch. Both boundaries now enforce the registry’s ASCII Git branch grammar. Tests exercise 14 invalid names and six valid controls at both boundaries. Upgrading the previous schema replaced the check constraint and passed the database regressions.

## Repository validation admitted out-of-range database IDs

**Request validation · [PACKAGE-HOSTED-PUBLISH-FLOW].** Listener tests observed two 19-digit repository identifiers above the PostgreSQL bigint maximum reach the forge boundary. Validation now checks the numeric ceiling before the forge call. The listener suite distinguishes the largest valid ID, its successor, leading zeros, signs and non-decimal spellings.

## Release requests accepted undeclared fields

**Request validation · [PACKAGE-HOSTED-PUBLISH-FLOW].** The listener accepted a valid commit request containing an extra archive field. It ignored that field and continued to use the bound repository. A non-string repository subdirectory also fell back to an empty path. Organization, package, repository and release requests now require exactly their declared fields. Repository binding requires a string subdirectory, with the empty string explicitly selecting the root.

## Publication acknowledged conflicting discovery metadata

**Integrity of retry receipts · [PACKAGE-HOSTED-PUBLISH-FLOW].** A scanner retry could change the license, summary, keywords or notices and receive a successful publication ID for the previous values. The existing catalog row stayed immutable. PostgreSQL now acknowledges only an eligible row whose four stored fields exactly match the retry. A disposable database regression changes each field independently and exercises an exact retry.

## Reviewer lookup returned a suspended principal

**Operator workflow · [PACKAGE-SECURITY-SCAN-APPROVAL].** In disposable PostgreSQL the owner-only reviewer lookup returned a suspended principal as an eligible candidate. Appointment independently denied the grant. Lookup and appointment now share the active human and GitHub binding checks and hold both rows stable for the transaction. The database regression checks that suspension denies both operations.

## Scan workers could renew stale tickets or reassign expired claims

**Fixed on feature branch · [PACKAGE-SECURITY-SCAN-VERDICT].** The scanner role could extend an expired ticket without rotating it in disposable PostgreSQL. The retry policy also lacked a check that retained the original submission. The database now requires retries to rotate tickets on the same submission and binds each verdict to its exact ticket by foreign key. The regression covers two competing worker connections, both invalid retry updates, and ticket replacement after a verdict.

## Collector admitted a different version than the publisher requested

**High · [PACKAGE-HOSTED-PUBLISH-FLOW] · Feature branch.** On disposable PostgreSQL, a collector with a current publish grant successfully inserted an epoch-2 submission for an epoch-1 intent. The row policy checked the grant alone. This admitted the wrong version to the review queue. Public availability still requires subsequent gates.

The corrected insert policy matches intent ID, publisher, package, epoch and ordinal and rechecks the current grant. The queue now checks for a previously frozen job using the exact-job read policy, restoring the caller’s scope afterward. The database regression in `src/manager/api/tests/live/review.sql` checks a mismatched epoch, a missing intent, grant revocation and exact retries. Deployment verification remains open.

## Release intent admission and publisher authorization

**High · Fixed on feature branch · [PACKAGE-HOSTED-PUBLISH-FLOW].** A disposable database accepted a new version reservation after the publisher’s grant had been revoked. Release intent insertion now shares the collector’s current-grant check. The database regression exercises revoked and stale-epoch grants and verifies that an authorized publisher can still reserve the same version afterward.

**Open · Publisher signature.** The request path still needs independent evidence of the publisher’s signature over the exact intent. Verify this boundary in the database-backed publication journey before enabling public writes.

## Revocation after approval did not stop publication

**High · [PACKAGE-HOSTED-PUBLISH-FLOW].** In disposable PostgreSQL, the scanner could make an approved version eligible after the publisher lost the package grant. The release table checked the digest, administrator approval, package and organization, but omitted current publisher authority. Both the release insert policy and queue selection now apply the same current-grant predicate as intent admission. Scanner reads of principals, memberships and grants are scoped to publishers of approved submissions.

The regression applies the simulated revocation before the publication statement and checks denial at insertion and omission from the queue. Concurrent revocation/finalization and authority changes between grant removal and reissuance still need separate evidence.

## Private source dispatch used the worker’s mounted configuration alone

**High · [PACKAGE-SECURITY-SCAN-VERDICT].** Receipt insertion checked the database operator’s selected NAP revision, but the worker had already opened the bundle and could send it to a different configuration selected by its mount. On the feature branch the worker now compares the mounted configuration ID and digest with the operator’s selection before it opens quarantine. A missing or mismatched selection stops processing. The worker still verifies the remote configuration and the database still checks the selection when recording a verdict. The regression exercises disabled and mismatched selections against disposable PostgreSQL. Production exposure has not been established.

## Published-source creation on filesystem mounts

**Fixed on feature branch · [PACKAGE-HOSTED-PUBLISH-FLOW].** The collector and scanner previously attempted an ordinary write after a read failure. Both now request an atomic generation-zero insert at the Cloud Storage API. A precondition failure succeeds only if the job can read back the exact existing bytes. The scanner’s source mount is read-only. A collector with only object-creation permission cannot verify an existing object after a lost response and must fail closed until readback or recovery is provisioned.

Transport fixtures verified the precondition and retry decisions. A local concurrency check ran 16 conflicting writes against the hard-link fixture and observed one winner. Eight identical retries succeeded. Cloud deployment and provider-backed concurrency verification remain open.

## Collector fetched source before applying the aggregate byte limit

**Fixed on feature branch · [PACKAGE-HOSTED-PUBLISH-FLOW].** The GitHub adapter fetched each blob before the release assembler enforced the 50 MiB limit. An oversized tree could therefore consume network requests and worker memory before refusal. The collector now checks declared sizes, modes, blob types and object IDs before fetching blobs, and checks each response against its declared length. A missing tree array fails the collection. The transport regression uses two 30 MB declarations and a fixture that distinguishes a fetch attempt from an immediate refusal.

## A matching agent revision did not establish the required execution mode

**Fixed on feature branch · [PACKAGE-SECURITY-SCAN-VERDICT].** A transport fixture returned an accepted verdict under a deliberately pinned sandbox-embodied configuration. The worker had verified the response digest and relied on operator review for mode validation. It now checks the configuration ID, disembodied mode and an explicitly empty tools array before opening a session and before returning a verdict. The provider’s tool-manifest check remains in place. There is no evidence this configuration was used in production.

## Production observations

A TLS-verified anonymous GET returned 200 for the plural hostname’s homepage and catalog API, 401 for the session endpoint, and 404 for the website’s release page. The singular hostname failed DNS resolution from the test host. These observations establish availability and guest-session behavior only. No production publication or private package access was exercised.
