# Released Osprey only

Parent: [Package Registry and Manager](package-manager.md). Contracts and owners are listed there.

## Released Osprey only `[PLAN-RELEASED-OSPREY]`

[PACKAGE-RELEASED-OSPREY]: compiler, runtime and proof tooling come from official releases. Osprey packages come from the registry.

- [x] Remove the compiler bootstrap's source tarball download. The installer verifies the official compiler archives and extracted trees on macOS, Linux and Windows.
- [x] Stage package inputs from approved registry pins and preserve release identity in the local mirror. A clean released compiler built the client and registry, the mirror served @osprey/native e1.r2 by its exact digest, and the client verified 30 files. A mismatched version pin failed while the previous mirror remained readable.
- [ ] Publish and add reviewed pins for graphics, json, vscode, uitest, flash-attn and rouge-score, and include the native host entry in a released registry bundle. The approved native e1.r2 bundle omits the host entry. Stage the WASI shim from an official Osprey release asset (#80, Nimblesite/osprey#481).
- [x] Remove the IR-to-Lean source checkout from `scripts/packages/prove-release-bytes.sh`. The proof runner requires the released translator and Lean model in a checksum-verified toolchain installation, then checks the same emitted IR and mutation witnesses.
- [ ] Install the published IR-to-Lean proof kit and rerun all Lean theorems on the release candidate. The required upstream release asset is tracked in Nimblesite/osprey#481 and package registry issue #80.
  - [x] Require successful kernel-checked counterexamples on the two deliberately mutated IR predicates. Lean must show that the mutant accepts `g` as a lowercase hexadecimal digit and a backslash as a URI byte while the corresponding release policy forbids each byte. Proof crashes and missing symbols fail the gate.
- [x] CI, deployment audit and release preflight reject Osprey source references before installing the toolchain. The check identified both existing source-dependent scripts; upstream release assets and verified registry packages are required to clear it.
- [x] Enforce host-only distributions. The compiler installer rejects package files before unpacking and checks the cached file set again, even when the tree digest matches. CI checks the staged client archives used by GitHub Releases, Homebrew and Scoop. Packages arrive only from the registry [PACKAGE-RELEASED-OSPREY].
  - On 2026-12-04, the published `osprey-pkg v0.2.1` archives for macOS, Linux and Windows all matched their GitHub asset digests and release-workflow attestations at `refs/tags/v0.2.1`. All three member lists passed the host-only check.
- [ ] CI: Analysis once per revision; test jobs need Build only; Deploy reuses the PR's verified result.
  - [x] Keep native and migration verification independent of the released editor packages and the browser WASI shim. CI builds the editor, hosted fixture and native tools as separate artifacts. The database policy job runs the complete replay, upgrade and forced-RLS checks without a browser. The hosted browser suite still gates the same release and runs with a freshly migrated PostgreSQL database.
  - On 2026-12-04, [run 47329748199](https://github.com/Nimblesite/osprey-packages/actions/runs/47329748199) passed the Linux native build, API tests and PostgreSQL policy tests at `4898758`. The required CI check stayed red because the approved graphics and flash-attn pins and the official WASI shim and IR-to-Lean kit were still absent.
