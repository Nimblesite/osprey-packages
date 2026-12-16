# Test Suite & CI/Deploy Pipeline Benchmarks

Measured against commit `d3dbdf81` (`v0.12.2` baseline) and after test-suite optimizations, using the pinned Osprey toolchain (`scripts/osprey-toolchain.sh`, `v0.43.0`) on Apple Silicon macOS at `nice -n 19` and GitHub Actions `ubuntu-24.04` / `ubuntu-latest`.

## Reproducing Commands

```bash
# 1. All local Osprey test suites (compile seconds, run seconds, peak RSS, 10 slowest tests each)
make _toolchain target/osprey-pkg target/osprey-registry _registry-editor-inputs
OSPREY_REGISTRY_SERVER="$PWD/target/osprey-registry" python3 scripts/packages/bench-suites.py all

# 2. Pinned compiler profiler on core-tests and api-tests
nice -n 19 ./target/osprey/osprey --profile --run src/manager/core/tests
nice -n 19 ./target/osprey/osprey --profile --run src/manager/api/tests

# 3. Native CLI publication regressions and packaged hosted browser suite
/usr/bin/time -p env OSPREY_PACKAGE_CLIENT="$PWD/target/osprey-pkg" OSPREY_REGISTRY_SERVER="$PWD/target/osprey-registry" python3 scripts/packages/test-package-publication.py
make _registry-website-fixture
/usr/bin/time -p node scripts/packages/test-registry-preview.cjs --built-hosted-account

# 4. PostgreSQL live suite (no browser)
make _registry-live-db-verify
```

## Suite Benchmark Summary (Local `nice -n 19`)

| Suite | Memory | Baseline Compile (RSS) | Baseline Run (RSS) | Post-Fix Compile (RSS) | Post-Fix Run (RSS) | Run Delta |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `fixture-check` | `gc` | 1.73s (129.0 MiB) | 0.90s (42.7 MiB) | — | — | — |
| `web` | `arc` | 4.13s (199.6 MiB) | 0.69s (3.1 MiB) | — | — | — |
| `web-editor` | `arc` | 6.78s (259.5 MiB) | 0.48s (2.9 MiB) | — | — | — |
| `cli-tests` | `gc` | 15.71s (342.8 MiB) | 0.64s (22.7 MiB) | — | — | — |
| `core-tests` | `gc` | 13.67s (323.2 MiB) | 13.36s (500.2 MiB) | 8.97s (385.4 MiB) | **4.44s** (583.8 MiB) | **-66.8%** |
| `api-tests` | `arc` | 25.67s (699.5 MiB) | 18.77s (119.8 MiB) | 18.41s (712.9 MiB) | **9.29s** (120.8 MiB) | **-50.5%** |
| `cli-e2e` | `gc` | 11.07s (375.2 MiB) | 71.57s (271.7 MiB) | 7.74s (391.4 MiB) | **26.36s** (61.1 MiB) | **-63.2%** |
| `test-package-publication.py` | `gc` | — | 24.8s (CI) | — | **21.4s** (local) | Parallelized |
| `--built-hosted-account` (Chromium) | `wasm/arc` | — | 87.4s (CI) | — | **7.27s** (local) | **-91.7%** |
| `api-tests-live` (PostgreSQL only) | `arc` | 17.52s (429.7 MiB) | 119.63s (15.9 MiB) | Sharded across 3 CI jobs | ~62s max shard | Sharded |

## Baseline 10 Slowest Tests Per Suite

### `core-tests` (244 tests — baseline run 13.36s, post-fix 4.44s)

1. `7.02s` — `ok 37 - native host: unanswered requests end in http.transport naming them (#213)` *(post-fix: <0.05s)*
2. `2.45s` — `ok 141 - fixtures: asset size bounds` *(post-fix: 1.87s)*
3. `1.02s` — `ok 39 - native host: large reads walk in linear time (#146)` *(post-fix: 0.68s)*
4. `0.91s` — `ok 147 - schema-check: long whitespace and identifiers` *(post-fix: 0.45s)*
5. `0.55s` — `ok 1 - bytes: encodings` *(post-fix: 0.39s)*
6. `0.41s` — `ok 32 - json: 100,000-byte strings and whitespace` *(post-fix: 0.26s)*
7. `0.33s` — `ok 56 - surface: native package requires no ambient grants` *(post-fix: 0.19s)*
8. `0.15s` — `ok 38 - native host: 429 replies are resent (#213)` *(post-fix: 0.11s)*
9. `0.09s` — `ok 111 - toml: long quoted strings` *(post-fix: 0.06s)*
10. `0.08s` — `ok 74 - release files: actual asset byte ceiling` *(post-fix: 0.05s)*

### `api-tests` (128 tests — baseline run 18.77s, post-fix 9.29s)

1. `4.56s` — `ok 102 - transient object-store refusals are retried within the run, never left for the hourly run (#153)` *(post-fix: <0.05s)*
2. `3.00s` — `ok 128 - workflow: CI intents and authorization over every token, grant, bundle and status` *(post-fix: 1.41s)*
3. `1.77s` — `ok 101 - object creation pins generation zero for both storage namespaces` *(post-fix: <0.05s)*
4. `1.48s` — `ok 99 - publication scan gates frozen bytes [PACKAGE-SECURITY-SCAN-VERDICT]` *(post-fix: 1.02s)*
5. `1.42s` — `ok 126 - workflow: chain, validity and signature` *(post-fix: 0.53s)*
6. `1.21s` — `ok 90 - source memo: clean-up outlasts a held cell` *(post-fix: 1.22s)*
7. `0.98s` — `ok 127 - workflow: Rekor SET and complete Sigstore bundle` *(post-fix: 0.46s)*
8. `0.94s` — `ok 63 - hosted API edge rotation` *(post-fix: 0.82s)*
9. `0.87s` — `ok 1 - auth: callback steps log outcome codes only` *(post-fix: 1.45s — includes suite startup)*
10. `0.42s` — `ok 64 - CLI native loopback browser handoff` *(post-fix: 0.34s)*

### `api-tests-live` (22 tests — PostgreSQL only, 119.63s total)

1. `61.64s` — `ok 10 - an approved version reaches the public catalog` (`Publication::check`)
2. `36.39s` — `ok 9 - GitHub Actions workflow grants, OIDC identity and Sigstore authorization on PostgreSQL` (`WorkflowCi::run`)
3. `3.55s` — `ok 14 - frozen release worker`
4. `3.50s` — `ok 7 - publishers edit, invite, govern members and grant releases`
5. `3.00s` — `ok 8 - mounted database adapters use restricted PostgreSQL services`
6. `2.67s` — `ok 18 - PostgreSQL-backed hosted API` (`catalogListener`; +Chromium browser checks in CI when `REGISTRY_BROWSER_CHECK=1`)
7. `1.66s` — `ok 6 - a registered person creates an organization and package`
8. `1.41s` — `ok 5 - first GitHub sign-in registers an account`
9. `1.12s` — `ok 11 - idle browser sessions`
10. `0.94s` — `ok 15 - public catalog writer`

### `--built-hosted-account` (6 Chromium journeys — baseline 87.4s, post-fix 7.27s)

1. `69.59s` — `registry-hosted-release.cjs` (`linkRepository` 45.5s backoff sleeps + `followStatus` 20.0s polling sleeps)
2. `6.55s` — `registry-hosted-passkey.cjs`
3. `5.60s` — `registry-hosted-catalog.cjs`
4. `2.37s` — `checkPackagedAccount` (`registry-hosted-account.cjs`)
5. `1.75s` — `registry-hosted-workflows.cjs`
6. `1.54s` — `registry-hosted-spinners.cjs`

## Profiler Findings (`osprey --profile` @ 997 Hz)

### `core-tests` (`11.05s wall · 3.24s CPU · 22,241 samples`)

- **Wait bottleneck (63% of wall time):** `registry_host::Native::fetchedAfter -> fiber_sleep -> nanosleep -> __semwait_signal` (**6,905 samples / 7.02s**) caused by `ok 37` (`nativeRetries`) sleeping `[2000, 5000]` ms on dead port `http://127.0.0.1:9`. Fixed by exporting `Native::webWith` and pinning production constants (`readRetries`, `busyRetries`, `throttleRetries`, `busyPause`) in `conformance_tests.osp`.
- **CPU hotspot (67.6% of on-CPU samples / 2.19s):** `osp_string_byte_at -> _platform_strlen` inside:
  - `registry::TypeDiagram::tokenize -> tokenStep` (353 samples)
  - `registry::Json::valueAt -> scanNumber / scanByteRun / exponentEnd -> Bytes::byteIn -> Bytes::at` (553 samples)
  - `registry::Bytes::everyByte -> allBetween -> Bytes::at` (171 samples)
  - `registry::Surface::scanFrom -> step -> byte` (91 samples)
  - `registry::Bytes::runEnd` (4.0% total CPU / 0.13s)
  - Root cause: the pinned runtime calls `strlen` inside `osp_string_byte_at` even on 8 KiB `Bytes::Blocks` windows (upstream runtime optimization candidate).

### `api-tests` (`14.39s wall · 1.70s CPU · 60,042 samples`)

- **Wait bottleneck #1 (44% of wall time):** `registry_api::CloudObjects::attempted -> fiber_sleep -> nanosleep -> __semwait_signal` (**6,306 samples / 6.33s**) across `ok 101` (`store(..., 503)`) and `ok 102` (`flakyStore`) sleeping `[250, 500, 1000]` ms. Fixed by exporting `CloudObjects::pausesMs` and `CloudObjects::createWithPauses`, asserting production pauses while running retry tests at `[0, 0, 0]`.
- **Wait bottleneck #2 (38% of wall time):** `registry_api::WorkflowSignature::run -> JwtKeys::checked -> await_process -> _pthread_join -> __ulock_wait` (**5.40s** across `ok 126`/`127`/`128`). Each `WorkflowSignature::verify` spawned two separate `sh -c` shells (14 subprocess forks including duplicate `mktemp`, `rm -rf`, `openssl base64 -d`, and `openssl x509 -inform DER`). Fixed by merging chain + EKU + leaf signature verification into one `sh -c` process with distinct exit codes (`10` chain vs `11` signature), cutting `ok 126`/`127`/`128` by 53–63%.
- **Wait bottleneck #3 (8.5% of wall time):** `registry_api::SourceMemo::released / prepared -> channel_recv -> osp_parked_wait_ms` (**1,222 samples / 1.21s**) in `ok 90` (`sourceMemoHeldCell`).
- **CPU hotspot (35.8% of on-CPU samples / 0.61s):** `registry_api::HostedDocs::unescaped -> HostedDocs::swapped -> osp_string_index_of -> osp_string_find_internal`, followed by ARC lock/drop overhead (`tracked_drop` 8.4% total, `pthread_mutex_lock` 3.7%, `__ulock_wait` 2.5% — upstream `Nimblesite/osprey#397`).

### `cli-e2e` & `test-package-publication.py`

- **`cli-e2e` (71.57s -> 26.36s):** ~20s was spent rebuilding `src/manager/api` from scratch instead of reusing Phase 1's `OSPREY_REGISTRY_SERVER`, and **35.6s** was spent in `healthy()` invoking `Native::web()` (7s retry sleep per dead poll) during `awaitServer(deadBase, 97)` (3 × 7.2s = 21.6s), `stop()` (7.0s), and cold startup (7.0s). Fixed by reusing `OSPREY_REGISTRY_SERVER` when set and using zero-retry `Native::webWith([], [], [])` for health probes only.
- **`test-package-publication.py`:** Serialized three 7s dead-port refusals (`http://127.0.0.1:9` plain + `--json`, plus `offline` refetch). Parallelized independent subtests via `ThreadPoolExecutor`.

### `--built-hosted-account` (87.4s -> 7.27s)

- **`registry-hosted-release.cjs` (69.59s):** Spent 45.5s sleeping through `replyTo` backoff (`[1500, 3000, 5000, 8000, 12000, 16000]`) and 20.0s sleeping through two 10s `data-console-delay` status polls. Fixed with a test-only `page.addInitScript` timer harness that records and asserts the exact production delays (`[1500, 3000, 5000, 8000, 12000, 16000]` and `[10000, 10000, 10000]`) while stepping through every real UI transition deterministically.
- **`registry-hosted-account.cjs`:** Ran 6 isolated `withHostedPage` journeys sequentially; now executes them concurrently via `Promise.all`.

## Baseline CI & Deploy Pipeline Breakdown

Measured on PR #228 CI (`49647431663`: **6m24s = 384s**) + Deploy (`49648748967`: **12m36s = 756s**) = **19m00s (1140s)** PR-to-live:

| Stage / Job | Baseline | Bottleneck | Optimization |
| --- | ---: | --- | --- |
| `Analysis` | 179s | Unused `setup-wasm` (8–27s), uncached `deslop` binary | Remove `setup-wasm`, cache `deslop` binary |
| `Build` | 54s | Did not upload `target/osprey-registry` | Upload `target/osprey-registry` for `cli-e2e` reuse |
| `Build hosted fixture` / `editor` | 46s / 69s | `setup-wasm` ran `apt-get install lld` + re-extracted tarballs (8–32s each) | Skip `apt-get` when `wasm-ld` present, fast extract |
| `Proofs: release predicates` | 114s | 92s apt + Lean every run, uncached | None: runs beside slower jobs, so a cache saves no waiting and would let a stored file stand in for a proof |
| `Tests: cli` | 144s | Rebuilt `api`, 35.6s dead-port sleeps, serial publication refusals | `OSPREY_REGISTRY_SERVER`, zero-retry health probe, parallel subtests |
| `Tests: core` / `api` | 49s / 69s | Unused `setup-uv` (~12s), real retry sleeps, double `openssl` shells | Restrict `setup-uv` to `cli`, zero-ms test pauses, single-shell verify |
| `Tests: migrations` | 38s | Unused `setup-dotnet` (~8s; migrator is Native AOT) | Remove `setup-dotnet` |
| `Tests: hosted registry` | 266s | Serialized PG + Chromium + 87s browser waits + unused `setup-dotnet` | Parallel 3-shard matrix (`publication`, `workflow-and-db`, `browser`), Playwright only on `browser`, drop `setup-dotnet` |
| `Deploy / Audit` | ~325s | Reran full CI even when merged tree == passing PR head tree | Reuse PR CI only on exact git tree match + passing `ci.yml` `CI` job |
| `Deploy / Database migration` | 247s | Rebuilt .NET AOT migrator image (216s) + applied unchanged `schema.yaml` | Skip build and apply only when context + migrator match the last applied migration; never reuse an image by tag |
| `Deploy / Build website` | 56s | Uncached Osprey toolchain + slow `setup-wasm` | Add `toolchain-cache` + faster `setup-wasm` |
| `Deploy / Build API image` | 81s | Uncached BuildKit layers | None: production images are always built from the commit, never from cached layers |
