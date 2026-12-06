# Osprey extra security flag

Parent: [Package Registry and Manager](package-manager.md). Spec: `[PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]`.

## Flag `[PLAN-OSPREY-EXTRA-SECURITY]`

Owner order 2026-12-06: first-party `@osprey` packages release through GitHub Actions without a passkey cosign on every version. The owner signs with a passkey once, when granting a new package's workflow, and approves every version as reviewer. The two-person rule (`[PACKAGE-HOSTED-PUBLISH-CI-COSIGN]`) stays in the code behind one flag, `osprey-extra-security`, and is meant to come back.

- [x] Add the flag as `registry.osprey_extra_security()` in `schema.yaml`, returning `false`. It is the only switch; a reviewed change to that function turns the two-person rule back on.
- [x] With the flag off, `pending_release_intent` sends `cosignRequired` false and stops requiring a cosignature for `@osprey` workflow intents. It still requires the grant to be signed by a seated `@osprey` roster member. `cosign_eligible` answers false, so the console offers no cosign step. `CollectJob` is unchanged.
- [x] Reviewer approval is unchanged: every version, `@osprey` or not, still waits for the appointed reviewer.
- [x] The live PostgreSQL test `workflow_ci.osp` covers both states. With the flag on, an intent is held until cosigned and is collected after the cosignature. With the flag off, a second intent is pending at once and offers no cosign step. It is held again while its grant's signer is not on the roster.
- [ ] Deploy through GitHub Actions from `main`. Release `@osprey/signal-flow` e1.r6 from osprey-native's `registry-release` workflow with no cosign; the reviewer approves it.
- [ ] Turn the flag back on (`true`) when the owner decides. Tracked by the critical security issue filed with this change.

## Reviewer notifications `[PLAN-REVIEW-NOTIFY]`

Owner order 2026-12-06: the reviewer must never miss a version waiting for approval. Spec: `[PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]` (always-on reviewer approval).

- [ ] Approvals dashboard at `/approvals/`. It lists every version awaiting approval: package, version, digest, publisher, how it was signed (passkey or workflow, with the run link), when it was scanned, and an **Approve** button that opens the release status page. It reads the existing `readyReviews` query, so the dashboard and `/packages/mine/` never disagree. The header links to it for reviewers, with a count.
- [ ] Email to the appointed reviewer when a version's scan is accepted and it awaits approval: one message per version, with the package, version, publisher and a link to the dashboard. Sent from the scan worker after it records an accepted scan, at most once per version, through a transactional mail API whose key is held in Secret Manager. A failed send never blocks the scan; the hourly run retries unsent notices.
