# Osprey extra security flag

Parent: [Package Registry and Manager](package-manager.md). Spec: `[PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]`.

## Flag `[PLAN-OSPREY-EXTRA-SECURITY]`

Owner order 2026-12-06: first-party `@osprey` packages release through GitHub Actions without a passkey cosign on every version. The owner signs with a passkey once, when granting a new package's workflow, and approves every version as reviewer. The two-person rule (`[PACKAGE-HOSTED-PUBLISH-CI-COSIGN]`) stays in the code behind one flag, `osprey-extra-security`, and is meant to come back.

- [x] Add the flag as `registry.osprey_extra_security()` in `schema.yaml`, returning `false`. It is the only switch; a reviewed change to that function turns the two-person rule back on.
- [x] With the flag off, `pending_release_intent` sends `cosignRequired` false and stops requiring a cosignature for `@osprey` workflow intents. It still requires the grant to be signed by a seated `@osprey` roster member. `cosign_eligible` answers false, so the console offers no cosign step, and `.github/actions/release/action.yml`, `/docs/publishing/` and `/docs/for-ai/` link `/approvals/` instead of asking for a passkey cosignature. `CollectJob` is unchanged.
- [x] The live PostgreSQL test `workflow_ci.osp` covers both states. With the flag on, an intent is held until cosigned and is collected after the cosignature. With the flag off, a second intent is pending at once and offers no cosign step. It is held again while its grant's signer is not on the roster.
- [x] Owner order 2026-12-15: the 24-hour rebind quarantine (#129) is enforced only while the flag is on. A rebind still records `quarantine_until` and its binding event for the audit trail, but with the flag off the new source releases at once: every release and collect gate in `schema.yaml` reads `NOT registry.osprey_extra_security() OR` the quarantine check, and `account_listing` shows no quarantine. `review.sql` checks both states.
- [x] Owner order 2026-12-15: an `@osprey` version needs no reviewer approval while the flag is off; only other publishers' versions wait for one. `waive_approval` records the approval with no reviewer when the scan accepts the version, and the scan worker wakes the collector to publish it. `workflow_ci.osp` covers both flag states and proves another organization's version still waits.
- [ ] Deploy through GitHub Actions from `main`. Release `@osprey/signal-flow` e1.r6 from osprey-native's `registry-release` workflow with no cosign and no approval.
- [ ] Turn the flag back on (`true`) when the owner decides. Tracked by the critical security issue filed with this change.

## Reviewer notifications `[PLAN-REVIEW-NOTIFY]`

Owner order 2026-12-06: the reviewer must never miss a version waiting for approval. Spec: `[PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]` (reviewer approval of other publishers' versions).

- [x] Approvals dashboard at `/approvals/` (`ConsoleApprovals`, tested in `console_approvals_tests.osp`). It lists every version awaiting approval: package, version, digest, publisher, how it was signed (passkey or workflow, with the run link), when it was scanned, and an **Approve** button that opens the release status page. It reads the existing `readyReviews` query, so the dashboard and `/packages/mine/` never disagree. The header links to it for reviewers, with a count. An **Approve all** button sends every listed id and digest to `POST /v1/reviews/approve` (at most 50). The registry approves each one the reviewer may approve and reports the refused ids (`review_http_tests.osp`, `console_approvals_tests.osp`).
- [x] A version superseded by a newer published one leaves the queue and the release page's in-flight notice, because approving it would only publish an older version (signal-flow e1.r3 after e1.r6). A refused sign now names both causes: a manual release needs the publish-release permission, and a GitHub Actions release needs no passkey, only approval on `/approvals/` (`review.sql`, `console_tests.osp`).
- [x] A sign link (`?intent=`) for the release already in flight, signed by passkey or GitHub Actions, shows only its progress and the Approvals link. It never shows a passkey button or a permission error again (native e1.r11, 2026-12-06; `console_tests.osp` signed sign links).
- [ ] Email to the appointed reviewer when a version's scan is accepted and it awaits approval: one message per version, with the package, version, publisher and a link to the dashboard. Sent from the scan worker after it records an accepted scan, at most once per version, through a transactional mail API whose key is held in Secret Manager. A failed send never blocks the scan; the hourly run retries unsent notices.

Tracking: [#154](https://github.com/Nimblesite/osprey-packages/issues/154). `readyReviews` already carries `digest`, `scannedAt`, `signedBy` and `run`, asserted in `review.sql`.

## Immediate publication `[PLAN-PUBLISH-ON-APPROVAL]`

Owner order 2026-12-06: once the reviewer approves, the package goes live; nobody waits for the hourly run. Tracking: [#153](https://github.com/Nimblesite/osprey-packages/issues/153). Spec: `[PACKAGE-HOSTED-PUBLISH-FLOW]` step 9.

Production evidence: most approvals went live in 133–326 s, but synth e1.r2 took 55 minutes and osc e1.r2 never published. A transient object-store error failed its publish, and the next scanner cold start (about 90 s) used up most of the 2-minute source-freshness window.

- [x] Retry transient Cloud Storage failures (429, 5xx, transport errors) within the run, with bounded backoff. A 412 keeps the exact-bytes check. Done: `CloudObjects` tries 4 times, 250/500/1000 ms apart; `object_tests.osp` covers 503, 429, transport, persistent 500 and 403.
- [x] A failed run of either worker is retried at once (`max_retries = 2`, set by the GitHub Actions image roll and Terraform) instead of waiting for the hourly schedule. Both workers are idempotent: keyed scan receipts and replay-safe publication.
- [ ] Source freshness window: osc e1.r2 did not miss it. Its intent was invalidated out of band at 03:00:59 (no rebind event), before the 03:02 scanner run. Measure approval-to-live after deploy, and widen the window only if a production run misses it.
- [x] Edge freshness: anonymous catalog, package and publisher replies were cached at the edge for `s-maxage=300` plus `stale-while-revalidate=600`. A published version could stay invisible on `/v1/packages/{key}` for up to 15 minutes; signal-flow e1.r6 published at 08:32:43Z and was still missing at 08:37Z. Now `s-maxage=60, stale-while-revalidate=60`, so a published version shows within about 2 minutes. The API memo already rereads every 60 s.
- [x] The collector drains its queue in one execution, up to 20 steps until idle or refused, instead of one step per run. Native e1.r11, authorized 08:46Z, sat behind stale r7–r9 until three manual runs cleared them (`OneShot::drain`, `oneshot_tests.osp`).
- [x] Live test: the first object-store insert fails transiently, and the approved version still publishes in the same cycle. Measure approval-to-live in production after deploy; target under 3 minutes. Done: the live PostgreSQL suite publishes through the real `CloudObjects` client while Cloud Storage answers 503 to the first insert (`ScanWorkerTests::storeFlaky`), and the version publishes on the second insert of the same run. With retries off (`attempts = 1`) it goes red. Production: signal-flow e1.r6 was approved at about 08:31:40Z and published at 08:32:43Z.
