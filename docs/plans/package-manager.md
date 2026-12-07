# Package Registry and Manager

> **ONE WAY TO RELEASE.** A package version reaches the public registry one way only: a publisher signs an intent for a commit in the package's bound GitHub repository, and the registry fetches, freezes, scans and publishes that commit itself ([`[PACKAGE-HOSTED-PUBLISH-FLOW]`](../specs/ecosystem/PackageRegistryDeploymentAndOwnership.md#releasing-from-a-github-repository-package-hosted-publish-flow)).

## 🚨 FIX FIRST: API documentation is never published `[PLAN-API-DOCS]`

Owner order 2026-12-06. Every package page links **API documentation**, and every link is dead. Tracking: [#161](https://github.com/Nimblesite/osprey-packages/issues/161) (also [#104](https://github.com/Nimblesite/osprey-packages/issues/104)). Spec: [`[PACKAGE-HOSTED-API-DOCS]`](../specs/ecosystem/PackageRegistryDeploymentAndOwnership.md#api-documentation-package-hosted-api-docs).

**Evidence:**
- `GET packages-content…/v1/releases/<digest>/docs/api/index.html` returns 404 `release.docs-unavailable` for every published release (signal-flow e1.r6 and e1.r4, native e1.r10, graphics e1.r2).
- The same request from a browser that holds any cookie for the content host returns 421 `req.host`.
- The scanner logs `docs: skipped <digest> (docs.generate-failed)` on every publication.

**Root causes:**
1. `ReleaseDocs::generate` (`src/manager/api/scan/lib/release_docs.osp`) compiles the release's files **alone**. Every import from a dependency is unresolved: signal-flow e1.r6 reports `unknown symbol path ui::Pick`, `Runtime::step`, `Canvases::pointer`… from `@osprey/native`. So the compiler emits no `api/index.html`, and the bundle is refused.
2. `publishDocs` (`src/manager/api/scan/src/main.osp`) turns that failure into `Success "skipped"`. The release publishes with a dead docs link, and nothing fails, alerts or retries.
3. `contentRequest` (`src/manager/api/lib/hosted_service.osp`) refuses any request carrying `Cookie`, so real browsers get 421 instead of docs.

**Steps, in order; each is ticked only with its passing test or live check:**
- [x] 1. **Resolve dependencies into the docs sandbox.** Done: `ReleaseDocs::generate` resolves runtime and build edges breadth first through `registry.dependency_release`, verifies each bundle and its key, epoch and floor, and compiles the `DerivedProject` that `osprey-pkg build` also writes (`scan_tests.osp`). Before running the compiler, write the release's exact locked dependency closure from the release store into the docs workspace, as `osprey-pkg fetch` lays it out: each dependency's verified bundle by digest (`.osprey/packages/<key>/<digest>/`), plus a generated `osprey.toml`/lock naming them. Generate exactly as a consumer builds. Verify each dependency against its digest first, and never fetch from the network or from Osprey source.
- [x] 2. **Keep the compiler's error.** On failure, record the compiler's first diagnostic lines (no secrets) in the scan log and in a `release_docs` status row: `generated`, `failed: <reason>` or `too-large`. Never print a bare "skipped". Done: the scan log carries the first three compiler lines and `registry.release_docs` records `generated` or `failed: <reason>` per release (`publication.osp`).
- [x] 3. **No silent dead link.** The package page shows **API documentation** only when the docs object exists for that digest. A release whose docs failed shows "API documentation could not be generated" with the reason. Tested in `presentation_tests.osp` and the hosted browser test.
  - Phase 1, done: the public catalog validator accepts an optional per-release `docs` outcome. The package and versions pages link only `Generated`, name a `Failed` reason as text, and show nothing otherwise. Tested in `presentation_tests.osp` and `registry-hosted-catalog.cjs`.
  - Phase 2, done: `approved_catalog_body` emits `docs` from `release_docs`, and `record_release_docs` marks the catalog for rebuild. It shipped only after phase 1 deployed, so no API or website revision still running ever sees a member it would refuse. Live PostgreSQL test: a failed outcome is listed, then re-recording it as generated marks the catalog dirty and the rebuild lists `Generated`.
- [x] 4. **The content host ignores cookies.** Done (`release_http_tests.osp`, `registry-hosted-account.cjs`). `contentRequest` admits GET requests for docs, README and license on the content host whatever `Cookie` they carry: it never reads or trusts them and never sets them. `Authorization` stays refused. Test: a docs GET with `Cookie: _ga=x` returns 200, not 421.
- [x] 5. **Live publication test.** In `src/manager/api/tests/live`, a package that imports a dependency publishes, and its `/docs/api/index.html` returns 200 with the dependency's types linked. Run it with the pinned released compiler (`[PACKAGE-RELEASED-OSPREY]`). Done (PR #189): `@atlas/app` imports published `@atlas/native`'s `hosts::Hosts`; a scanner whose docs input runs `target/osprey/osprey` through the production resolver (`ReleaseDocs::resolving`) publishes it, records `generated`, and the real API serves `api/index.html` linking `app-planner-opened.html` and the dependency's `hosts-hosts-window.html`, each 200, with a missing page 404. Dropping the dependency closure turns it red.
- [ ] 6. **Backfill.** Code done: every idle scanner cycle documents the newest eligible release with no `release_docs` row (`ScanJob::backfill`), replacing `backfill-release-docs.sh`, then retries the newest failure that is a week old (live test). Production on 2026-12-08: graphics, json and osc have docs (json's `/docs/api/index.html` returns 200). Every release importing @osprey/native fails `docs.too-large` (28–32 MB against 16 MB), blocked on Nimblesite/osprey#494. 2026-12-08 (PR #189): a run now claims `docs.interrupted` before it starts and backfill records an unreadable bundle, because live native e1.r2 had no outcome while newer releases did (a killed run had recorded nothing, so every idle cycle recompiled it). The bare `docs.generate-failed` on native e1.r10/r11, signal-flow e1.r6/r10, synth and vscode now says why when retried: `docs.killed` with the signal, a silent exit's status, `docs.no-index` or `docs.unmeasured`. Then confirm in production that each package page's docs link returns 200.
- [x] 7. **Alert.** Alert on any docs failure for a published release, alongside the existing worker alerts. Done: `google_monitoring_alert_policy.docs_generation_failed` in `src/manager/ops/terraform/alerts.tf` matches `^docs: failed ` log entries from `google_cloud_run_v2_job.scan` with a 5-minute notification rate limit (`collector.tftest.hcl`).

Goal: deliver the registry this plan's contracts fix: a local engine with canonical digests, locks and a complete resolver; a verifiable public registry with TUF trust, hosted ownership behind the same Osprey API, hermetic publication and fair discovery; and a hardened general-availability launch. The folder registry, verified fetch/install, deterministic resolver, locks, overlays and folder publish already run (`make _registry-test`, CI job `test`: client suites under GC, API and WASM suites under ARC).

Contract: [Package Management](../specs/ecosystem/PackageManagement.md), [Trust and Discovery](../specs/ecosystem/PackageRegistryTrustAndDiscovery.md), [Domain Model](../specs/ecosystem/PackageDomainModel.md), [Domain Invariants](../specs/ecosystem/PackageDomainInvariants.md), [Evidence and Fair Discovery](../specs/ecosystem/PackageEvidenceAndDiscovery.md), [Python-Flavor Ports](https://github.com/Nimblesite/osprey/blob/main/docs/specs/ecosystem/0043-PythonFlavorPorts.md), [Deployment and Ownership](../specs/ecosystem/PackageRegistryDeploymentAndOwnership.md), [Organization Governance](../specs/ecosystem/OrganizationPackageGovernance.md)

## Who finishes what `[PLAN-OWNERS]`

Every open item below has one owner. An owner ticks an item only with the passing suite or the live check that proves it, in the same commit.

| Sections | Owner |
| --- | --- |
| `[PLAN-STANDUP]`, `[PLAN-ENGINE]`, `[PLAN-REGISTRY-TRUST]`, `[PLAN-ROLLOUT-CONTRACTS]`, CI and the end-to-end chain test | OspreyPackagesDeploy2 |
| `[PLAN-CONSOLE]`, `[PLAN-REGISTRY-HOSTED]`, `[PLAN-REGISTRY-PUBLICATION]`, `[PLAN-DISCOVERY]`, `[PLAN-ROLLOUT-OWNERSHIP]`, `[PLAN-ROLLOUT-LOGIN]`, `[PLAN-ROLLOUT-PUBLICATION]`, website items of `[PLAN-ROLLOUT-EDGE]` | OspreyPackagesDeploy3 |
| `[PLAN-REGISTRY-SECURITY-SCAN]` and the per-version review boundary | registry-review |
| Deploy, edge and operations items of `[PLAN-ROLLOUT-EDGE]`, `[PLAN-ROLLOUT-REHEARSAL]`, `[PLAN-ROLLOUT-PRODUCTION]`, `[PLAN-LAUNCH]` | OspreyPackagesDeploy1 |

Items no agent can complete, because each needs a person or an outside party:

- The independent security, cryptography, privacy and fairness audit (`[PLAN-LAUNCH-HARDENING]`).
- Offline 3-of-5 root custody, 2-of-3 release-role HSMs and four external witnesses (`[PLAN-LAUNCH-HARDENING]`).
- Two separately administered SLSA Build L3 platforms (`[PLAN-REGISTRY-BUILD]`).
- The owner steps: the launch budget and the GitHub OAuth app ([ops README](../../src/manager/ops/README.md)), merging PR #1, and the core `@osprey` account ([DEPLOY.md](../DEPLOY.md)).

## Plan files `[PLAN-INDEX]`

- [Local package engine](engine.md)
- [Verifiable public registry](registry.md)
- [Quality, discovery and website](discovery.md)
- [Released Osprey only](released-osprey.md)
- [Publisher console](console.md)
- [GitHub Actions deployment](github-actions-deployment.md)
- [Osprey extra security flag](osprey-extra-security.md)
- [Operational launch](launch.md)
- [Hosted rollout: contracts, ownership and login](hosted-foundations.md)
- [Hosted rollout: publication and first-party packages](hosted-publication.md)
- [Hosted rollout: edge, rehearsal and production](hosted-edge-and-production.md)
