# Local package engine

Parent: [Package Registry and Manager](package-manager.md). Contracts and owners are listed there.

## Stand it up anywhere `[PLAN-STANDUP]`

- [ ] (verify) The folder registry serves a second machine at its LAN address: `GET /v1/health` and `GET /v1/packages/@demo/maths` answer from another host on the same network (last seen 2026-11-27 from a Linux aarch64 VM) [PACKAGE-FOLDER-REGISTRY].

## Local package engine `[PLAN-ENGINE]`

### Canonical build plan and release artifacts `[PLAN-ENGINE-BUILD]`

- [x] Enforce submission size limits before content inspection in release assembly. The core bundle rejection test checks that an over-count tree receives the file-limit reason before Python header validation [PACKAGE-SOURCE-CANONICAL].
- [x] Generate the canonical deterministic `BuildPlan` and `ReleaseIdentityEnvelope` (`BuildPlan::canonicalPlan`, `BuildPlan::digest`, `BuildPlan::canonicalRelease`, `BuildPlan::releaseDigest` in `src/manager/core/src/build_plan.osp`) with the `H(d,x)` domains `osprey.build-plan.v1` and `osprey.release.v1`, proven byte-for-byte against `build-plan.json` and `release-identity-envelope.json` golden vectors in `build_plan_tests.osp` (351/351 core tests green) [PACKAGE-SOURCE-CANONICAL] [PACKAGE-TYPE-INVARIANTS] [PACKAGE-CONFORMANCE].

### Release lock, provider catalog, CAS and atomic activation `[PLAN-ENGINE-LOCK]`

- [ ] Implement the RFC 8785 `osprey.lock` as the `ReleaseLockfile`/`DevelopmentLockfile`: bind manifest, selected-root source, the typed TUF/status/log verification bundle, catalog snapshot and `asOf`, policy, the complete runtime/toolchain/SDK/sysroot, target/CPU/flags, sandbox, normalized environment/time/randomness, system artifacts, provenance and the complete transitive graph [PACKAGE-TYPES]; canonically sort and deduplicate every set-like array, encode UTC millisecond times, non-negative integers and digests once, retain Merkle proof order and store structured reason-code proofs (list order and duplicates are done in `manager/core/src/set_order.osp`; times, digests and reason codes are unverified) [PACKAGE-TYPE-INVARIANTS].
- [ ] Resolve each system capability through the threshold-signed provider catalog: one catalog entry per capability and one digest per provider identity across the graph; publishers never choose host packages [PACKAGE-MANIFEST].
- [ ] CAS-stage the manifest, optional release lock and immutable development state, commit one fsynced recovery journal and replay it before every read so mutations expose exactly old or new state, and ignore nested overlays [PACKAGE-TYPE-INVARIANTS]. Add a per-user content-addressed cache partitioned by hash algorithm and digest, verified on ingress and before materialization, with cache locks, concurrent fetch deduplication, interrupted-write recovery, lock-rooted garbage collection and corruption self-healing; materialize package graphs read-only through staging plus atomic rename and never run package content during fetch, install, build-plan creation or activation [PACKAGE-THREATS].
- [ ] Permit live local source edits without resolution: rehash them into each development build's CAS snapshot, recheck contracts, effects and policy, emit a signed `SignedDevelopmentBuildReceipt` with the actual derived digests and invalidate only the local topology lock when a local manifest changes [PACKAGE-LOCAL-OVERRIDE].
- [ ] Make bare `build`, `run`, `test` and `docs` select the live-root development lock without network or resolution (`build`, `run`, `test` and `docs --docs-dir <directory>` select the development lock when overrides are active; nearest-ancestor multi-root selection is pending) and `build --release` the release lock with nearest-ancestor root selection and multi-root repositories, one lock per root and no release-dependency on unpublished siblings [PACKAGE-LOCAL-OVERRIDE].
- [ ] Require unexpired TUF state for resolve, fetch and activate; allow a cached verified graph to rebuild after expiry only with an explicit stale-freshness report; confine known revoked bytes to a capability-denied `--audit-revoked` reproduction [PACKAGE-TRUST].
- [ ] Close the type-level confinement gap: refuse an ambient builtin in a dependency source root unless the root grants its capability; until then the scan is the gate and the lock is the evidence (done: `Surface` scan, `resolution.capability` in `lock`, `capability.surface` in `install` and `verify`). The type-level refusal is an ospreylang compiler feature and waits on a release that has it [PACKAGE-CAPABILITY-CONFINEMENT].

### Resolver completion `[PLAN-ENGINE-RESOLVER]`

- [ ] Evaluate every time-dependent objective at the signed catalog `asOf`, not the host clock, and include it in the deterministic inputs (`Objective::overdueDays` already takes milliseconds; `asOf` arrives with the [PLAN-REGISTRY] signed catalog). Check: on a representative 100,000-release catalog after metadata load, the CI reference machine keeps ordinary add/update p95 below 2 s and adversarial unsat below 10 s without weakening completeness or determinism [PACKAGE-RESOLUTION].

### Command surface completion `[PLAN-ENGINE-COMMANDS]`

- [ ] Implement the hosted `yank` and the authenticated `publish`. `audit` is done (`60fd81b`, `audit_tests` in `cli/tests`): every locked release checked against the registry listing, `audit.yanked`, `audit.vanished` and `audit.replaced` findings, failing closed on an unreadable registry or lock. The `login` client is done (`dbd1625`, `login_tests`: PKCE S256, loopback callback, state and code checks, token exchange, OS credential store via stdin); it waits on the server routes of `[PACKAGE-HOSTED-CLI-LOGIN]` for a live test. Folder-registry `yank --folder` is done (`a35da0a`, `yank_tests` in `cli/tests`): one release slot per marker, listed as `"status":"Yanked"`, never chosen afresh by `lock` or `fetch`, kept when already locked [PACKAGE-API] [PACKAGE-RESOLUTION].
- [ ] Make `add`, `remove`, `lock` and `update` show dependency, epoch, capability and vulnerability deltas before one atomic manifest/lock update whose per-key baselines are rebased, the overlay graph validated and release/`publishedBaseLock` written only for a complete registry solution, and snapshot-test the remaining auth, quarantine, revocation and missing-system-capability diagnostics (terse success, offline, conflict, capability and recovery lines are asserted) [PACKAGE-API] [PACKAGE-LOCAL-OVERRIDE].
