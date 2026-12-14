# Osprey package system

The registry and package client are written in Osprey and built by the existing compiler. [The package-manager plan](../../docs/plans/package-manager.md) tracks delivery against [the package specs](../../docs/specs/ecosystem/PackageManagement.md). The folder registry, hosted registry (`packages.ospreylang.dev`), authenticated passkey and GitHub Actions OIDC/Sigstore publishing, source verification, deterministic resolution, locks, local overrides, reviewer approvals (`/approvals/`), and uv integration all run today.

The loopback consumer uses Default-flavor source. Real compiler checks also pass for Python-flavor packages: bare `build`, `build --run`, and relative or absolute `--project` paths from another directory. Derived compiler manifests live under the selected project's `.osprey/build/`; see the [package guide](https://packages.ospreylang.dev/docs/packages/) and [For AI agents](https://packages.ospreylang.dev/docs/for-ai/) for usage and manifest rules.

## Layout

| Directory | Responsibility |
| --- | --- |
| `core/src/` | Names, identities, canonical JSON/source rules, SHA-256, capability surfaces and the implementation-language gate |
| `core/host/` | File, tree, HTTP, process and console effects with native handlers |
| `core/manifest/` | TOML parser and manifest validation |
| `core/resolver/` | CDCL solver and deterministic package graph/objective selection |
| `api/` | Startup catalog, pure HTTP router and folder-registry listener; `api/tests` holds its auth, database, governance and hosted suites, `api/tests/live` the live PostgreSQL suite |
| `cli/` | Manifest/lock commands, verified installation, local overrides, folder publication, build preparation and reports |
| `web/`, `web/editor/` | The registry website and the VS Code package workspace, both WASM |
| `core/tests/`, `cli/tests/` | Core (with manifest and resolver) and client suites, including fixture-driven source, graph, lock, capability and Python-plane checks |
| `core/fixture-check/` | Schema, canonical-order and specification-reference checks for declarative fixtures |
| `cli/e2e/sample-registry/` | Example release trees the loopback demo serves |
| `cli/e2e/` | Loopback server/client demo and Default-flavor consumer |
| `core/blockers/` | Explicit probes for incomplete host capabilities |
| `core/schemas/package-registry.td` | Canonical domain model shared with the Package Domain Model spec |

These projects compose sibling modules through explicit `source_roots`. Registry suites are ordinary modules called by their project's `src/main.osp`; use the commands below rather than assuming test-file discovery selects them.

## Run a registry

`make registry-serve` mirrors the approved `@osprey` releases pinned in `scripts/packages/osprey-release-pins.tsv`. The package client fetches each bundle by digest, verifies the source and checks its key and version before staging its original release directory in `target/local-registry`. The server listens on `http://127.0.0.1:8787`; pass that origin with `--registry` to use the local copy.

Staging fails if a pinned release is unavailable or its key, version or digest differs. It keeps the previous tree if verification fails.

To try the `@demo` sample registry and the e2e consumer instead:

```sh
make build
make _registry-serve-sample
```

The server reads `cli/e2e/sample-registry/` and listens on `http://127.0.0.1:8787`. Leave it running. In another terminal:

```sh
curl http://127.0.0.1:8787/v1/packages
./target/osprey-pkg lock --project "$PWD/src/manager/cli/e2e/consumer" --registry http://127.0.0.1:8787
./target/osprey-pkg fetch --project "$PWD/src/manager/cli/e2e/consumer" --registry http://127.0.0.1:8787
./target/osprey-pkg verify --offline --project "$PWD/src/manager/cli/e2e/consumer"
./target/osprey-pkg build --run --compiler "$PWD/target/osprey/osprey" --project "$PWD/src/manager/cli/e2e/consumer"
```

Every client command exits with its status code and prints `status: N`; require `0`. Pass commands directly as CLI arguments (or pipe one whitespace-separated command on stdin when called with no arguments). Prefix a command with `--json` for a structured report. The [command reference](https://packages.ospreylang.dev/docs/package-manager/) and [For AI agents](https://packages.ospreylang.dev/docs/for-ai/) cover local overrides, publication, manifest rules and update behavior.

A release directory is `@scope/name/<epoch>.<ordinal>/`. To serve another root, change [api/registry-server.json](api/registry-server.json), for example:

```json
{ "root": "/srv/osprey-packages", "address": "0.0.0.0", "port": 8787 }
```

The catalog is loaded at startup; restart the server after folder publication. Current filesystem handlers use POSIX `find`, `mkdir` and shell redirection, so an Osprey source implementation alone does not establish Windows host support. The second-machine acceptance probe is still open.

## Verification

```sh
make _registry-test
make _registry-blockers
```

`registry-test` runs fixture validation, manifest, client, core/API and loopback suites. `registry-blockers` deliberately asserts capabilities that are not delivered; it is expected to fail. `blockers/src/main.osp` includes binary reads and a historical million-element fallback/pipeline reproducer. A probe's current result must be measured before calling it a present compiler crash.

Source-digest fixtures contain independently computed goldens. The resolver is checked against bounded graph fixtures and an exhaustive search oracle; candidate and explanation helpers are shared, so that oracle independently checks search/optimal selection rather than every supporting rule. This is not the planned 100,000-release performance acceptance.

## Host capabilities and current limits

[core/src/capabilities.osp](core/src/capabilities.osp) supplies `doctor`'s inventory. File text I/O, HTTP, process execution, argv, exit status, stdin, lists/maps and byte-level string access are available. Remaining host gaps include binary-safe file reads, directory/stat/atomic-rename/fsync builtins and a UTC clock. File-tree handlers currently shell out. Dependency resolution reads a proposed manifest or overlay without writing it; interrupted network resolution leaves that file untouched. A reported final-write failure attempts to restore the original manifest/overlay and lock contents or absence, and reports any restoration error. Existing empty files remain present. Unreadable existing overlays or locks refuse the mutation. The final manifest/lock writes remain separate, so this is not crash-safe activation.

Bitwise builtins (`bitAnd`, `bitXor`, shifts and related operations) exist. The [inventory regression](tests/src/conformance_tests.osp) checks that these are absent from the blocked list. [core/src/sha256.osp](core/src/sha256.osp) still uses arithmetic/nibble lookup tables; that implementation choice no longer proves the language lacks bitwise operations.

Verified language boundaries relevant to these suites:

- `readFile` stops at the first NUL; a five-byte `a`, NUL, `b`, `0xff`, `c` probe currently has `byteLength` 1. Folder source bundles are text, not a binary asset format.
- Default syntax rejects field renaming such as `Success { value: answer }` and qualified bare variant patterns such as `Shapes::Dot =>`. Existing helpers avoid those forms.
- `checkAll`/`expectAll` require a list literal. A computed boolean list is rejected at code generation; assert its folded result explicitly instead.
- `==` on lists is rejected rather than comparing identity. `structuralEquals([1, 2], [1, 2])` performs the explicit deep comparison and returns `true`.
- Tail-call optimization is not implemented. Avoid treating an old stack-depth measurement as a stable recursion limit.
- A test callback's return value is not an assertion; use the test framework's checks. Keep expected output and assertion results separate.

## Security gates that run today

The table links the implemented folder-registry checks to their tests. Runtime request bounds are separate from registry tests. These checks do not establish publisher identity or complete the hosted trust contract; [the disclosure policy](../../docs/specs/ecosystem/PackageManagement.md#disclosure) says how to report a hole.

**FFI extern classification:** raw native `extern` declarations (`extern fn`, ML `extern`, Python `@extern`) are refused as `source.unclassified-builtin` (`io/unknown`) unless the package declares a native `[system.*]` capability (such as `ferroui/c-api`, excluding `io/*` and `python/interop`), which adds that system capability and the ambient `io/native` to the release's pinned surface; consumers must grant `io/native` on the dependency's key, because an `extern` can bind any host symbol. Unknown `term*` builtins, TypeScript `\u` escapes, and builtin shadowing remain refused unconditionally. Installed-dependency execution remains unverified; the existing ambient-builtin tests do not prove complete confinement of untrusted dependencies.

| Gate | Where | Test |
| --- | --- | --- |
| A response is a pure function of method, path and the startup catalog; no request touches the filesystem | `api/lib/router.osp` | `router_tests` "hostile probes": traversal, `%2e%2e`, `%40scope`, `//v1` all 404; `HEAD`/`PUT`/`DELETE` 405 |
| `Allow: GET` on 405; `nosniff`, `default-src 'none'`, `no-referrer` on every response; `immutable` caching only on digest-addressed bodies | `Router::hardeningHeaders`, `Server::headersOf` | `router_tests` "hardening headers" |
| Request bounds: 1 MiB body, 32 KiB headers, 5 s | the Osprey runtime (`http_server_internal.h` in ospreylang) | recorded as S4; not a registry test |
| 128 MiB bundle bound before parsing | `Bundle::sizeCode` | `bundle_tests` |
| Strict JSON: depth 64, duplicate keys, surrogates, control bytes, UTF-8 | `core/src/json.osp` | `json_tests` |
| Path grammar, kind gate, LFS pointers, 10 000 files / 50 MiB | `core/src/paths.osp`, `source.osp`, `core/manifest/release_files.osp` | `paths_tests`, `fixtures/folder/refusals.json`, `fixtures/malicious/` |
| Recomputed `SourceDigest` equals the claim and the request before any write | `Bundle::verify`, `Fetch` | `bundle_tests`, `cli/tests` fetch suite |
| Install directory derived from the verified identity only | `Fetch::installDir` | `cli/tests` fetch suite |
| Lock scopes, names and digests pass the name and digest grammars (`lock.shape`) | `Lockfile::keyOf`, `Lockfile::digestMember` | `tests/fixtures/lock/rejections.json` (traversal scope, bad name, traversal and short digests, non-sha256 manifest digest) |
| Every printed line has control bytes replaced by `?` | `Reports::printable`, `cli/src/main.osp` | `cli/tests` reports suite |
| Derived `osprey.toml` strings TOML-escaped; compiler invocation shell-quoted | `Build::quote`, `Host::shellWord` | `cli/tests` build suite |
| Locked builds never resolve; relocking checks registry continuity: a re-served digest is `lock.release-replaced`, a dropped locked release is `lock.release-vanished` unless `--accept-removals` (which the refusal names), and a current lock that does not decode is its `lock.*` code; each refusal writes nothing | `Lock` | `cli/tests` lock suite: exact lock bytes, `+`/`=`/`~`/`-` lines, every refusal by name |
| A candidate whose manifest is rejected is excluded with `lock.invalid-manifest`; a locked package whose installed manifest is rejected stops `build` with `build.manifest` before the compiler runs | `Lock`, `Build` | `cli/tests` lock and build suites |
| A published source that declares a builtin's name with `fn`, `let` or `mut` is refused with `source.shadowed-builtin`, so a declaration cannot hide a call from the surface scan | `Surface::declaredBuiltins`, `ReleaseFiles::treeCode` | `surface_tests` "shadowed builtin names" |
| Capability confinement: each release's surface (the ambient builtins its source names, outside comments and literal string text, including interpolation expressions, plus its `[system.*]` capabilities) is recomputed from the verified bundle; a release whose surface the root manifest does not grant on that key (`capabilities = [...]` on the dependency entry) is not a candidate (`resolution.capability`); the surface is pinned per package in `osprey.lock` and target-less `fetch`, `verify --offline` and `build` fail with `capability.surface` when an installed tree's recomputed surface differs | `core/src/surface.osp`, `Lock`, `Install`, `Verify`, `Candidates::capsOk` | `surface_tests` (table equals `fixtures/capabilities/builtins.json`), `graphs/grant.json`, `cli/tests` lock and verify suites, `fixtures/lock/rejections.json` surface cases |
| Python plane (P1–P3): the generated `.osprey/python/pyproject.toml` names no index and pins `index-strategy = "first-index"`; a member's own `pyproject.toml` may name no `[[tool.uv.index]]` (`python.index-forbidden`) and no `git`, `url` or outside-tree `path` source (`python.source-forbidden`); every sdist and wheel in `uv.lock` carries a hash or `lock` refuses it (`python.uv-lock-hashes`); each refusal runs no uv and writes no lock; sync is `uv sync --frozen`, verification `uv lock --check --offline` | `PythonPlane` | `cli/tests` python suite |

Named tests above cover the folder-registry subset. Python publisher-attestation identity checks and the public trust plane remain unfinished.

## Registry website

The homepage is the catalog. Search by name or description, browse packages by publisher or tag, open a package and download a release. **Release a package** (shown once signed in) opens `/release/`. Hosted publishing requires the authenticated publication-intent API.

To browse local packages, start `make registry-serve`, then run `make _registry-website-preview` with Wasmtime, jq and yq installed. Run `make _registry-website-serve` and open `http://127.0.0.1:4187/`. The release page loads package choices from the running registry and lets you review a commit. The preview identifies its source as a local, audit-unverified folder registry.

`make _registry-website` builds the separate GitHub Pages directory at `target/registry-site/`. Its catalog shows an unavailable state until the verified hosted projection is connected. Set `REGISTRY_API_ORIGIN` to the deployed HTTPS API origin when building to connect release preparation and GitHub sign-in. Publication requires the hosted signature and publication-intent routes.

## Hosted ownership model

[Organization governance](../../docs/specs/ecosystem/OrganizationPackageGovernance.md) prevents package-name sitting: `@org-a/helper-functions` and `@org-b/helper-functions` are independent valid keys. Every hosted package belongs to an organization, has one package administrator and permits multiple explicit publishing/maintenance permission holders. Personal ownership and global leaf-name reservations do not exist.

The [typeDiagram](core/schemas/package-registry.td) defines the model and [DataProvider YAML](ops/supabase/migrations/schema.yaml) defines ownership tables, pending GitHub logins, browser sessions, workflow grants, review scans, approvals and the public catalog projection. Bootstrap forces RLS and grants no runtime privileges outside the dedicated least-privilege roles. Run `make _registry-migration-check` to build the pinned DataProvider CLI and verify the migration twice against a disposable PostgreSQL instance. The [rollout plan](../../docs/plans/package-manager.md) tracks remaining items.
