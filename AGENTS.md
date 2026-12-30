# AGENTS.md 📦

🚨 OSPREY PACKAGE MANAGER HAS THE TIGHTEST SAFEGUARDS AGAINST SUPPLY CHAIN ATTACKS AVAILABLE. THERE IS ZERO TOLERANCE FOR SECURITY ISSUES. UPON ENCOUNTERING ONE, YOU MUST FIX IT IMMEDIATELY AND TELL THE USER

🚨 DO NOT SPIRAL OR HASSLE THE USER BECAUSE PACKAGES DON'T EXIST. CHECK DIRECTLY IN SUPABASE. THE ONLY THING YOU CAN'T ACTUALLY DO IS SIGN OR APPROVE RELEASES

**Osprey package manager:** `osprey-pkg` CLI, registry API (folder + hosted Cloud Run on Supabase), registry website, VS Code workspace. 🌐 <https://packages.ospreylang.dev/>

## 🐦 Osprey
- 📖 [docs](https://www.ospreylang.dev/docs/) · [types](https://www.ospreylang.dev/docs/types/) · [functions](https://www.ospreylang.dev/docs/functions/) · [operators](https://www.ospreylang.dev/docs/operators/) · [keywords](https://www.ospreylang.dev/docs/keywords/) · [stdlib](https://www.ospreylang.dev/docs/stdlib/) · [effects](https://www.ospreylang.dev/docs/effects/) · [spec](https://www.ospreylang.dev/spec/) · [releases](https://www.ospreylang.dev/docs/releases/)
- 🤖 [Python flavor for AI](https://www.ospreylang.dev/docs/python/for-ai/) · [formal verification](https://www.ospreylang.dev/docs/proofs/formal-verification/) · [hunt](https://www.ospreylang.dev/docs/hunt/) · [package manager](https://www.ospreylang.dev/docs/package-manager/) · [install](https://www.ospreylang.dev/docs/installation/)

## 🏗️ Architecture & Toolchain
- Work towards standardizing the Nimblesite terraform scripts across repos
- 🗄️ Backend = Osprey + Supabase + GCP (❌ Rust)
- 🚢 Releases = signed intent for a commit in the bound GitHub repo; registry fetches it (`[PACKAGE-HOSTED-PUBLISH-FLOW]`)
- ✅ `@osprey/*` releases need NO approval, cosign or grant request: GitHub Actions publishes them by itself. Never ask the owner to approve one. Approval is ONLY for other publishers. Flag: `registry.osprey_extra_security()` in `schema.yaml` (`[PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]`)
- 🧠 Memory (never a matrix, see `Makefile`): CLI = GC, API = ARC, WASM = ARC
- 📦 `make _toolchain` installs SHA-256 pinned Osprey (`scripts/osprey-toolchain.sh`) into `target/osprey`; bump tag there for newer releases. ❌ ospreylang checkouts/edits here
- 🚫 RELEASED OSPREY ONLY (`[PACKAGE-RELEASED-OSPREY]`): Osprey comes ONLY from GitHub release assets of `Nimblesite/osprey` and `@osprey/*` packages from the registry. Cloning, fetching, `codeload`/tarball/`git archive` downloads, vendoring or building ANY code from the osprey source tree is ILLEGAL, in scripts, CI, deploy, tests and tools. Missing artifact = blocker filed upstream, never a source workaround. Sole exception (owner ruling 2026-12-18): `scripts/packages/issue-graph.sh` fetches the unpublished `@osprey/issue-graph` at a pinned, hash-checked commit for `/docs/issue-graph/` (`[PACKAGE-ISSUE-GRAPH]`)
- 🚫 `@osprey/*` packages (native, graphics, json, signal-flow, uitest…) deploy ONLY via the registry. Bundling packages or any `.osp`/`.ospml` into a release tarball, brew or scoop is BANNED. Brew/Scoop/GitHub Releases = host binaries only (`[PACKAGE-RELEASED-OSPREY]`)
- 🎯 `make help` first. Specs + plans in `docs/`; cite IDs (`// Implements [GROUP-TOPIC]`)

## 🔒 Safety
- 🔐 Supply-chain integrity always: hashes, locks, trust never fail open; ❌ backdooring packages, ❌ loosening ownership model. Memory safety + security first; attack first

## 🧯 No fake proofs, no overfitting [PROOF-GUARD]
- 📐 A proof covers shipped code or it is deleted. What is shown about a hand-written copy or model counts for nothing until a test replays the model's printed cases on the shipped function. ❌ relabel a fake ("a model", "a sketch"): delete it and every claim that rests on it
- 🧪 ❌ a test that cannot fail: `assert(true)`, a swallowed error, an expected value computed by the code under test
- 🥇 ❌ a golden recorded from our own output and presented as upstream truth: say where each expected value comes from
- 🎯 ❌ behaviour keyed on a name, a literal or a test input to make a check pass: fix the rule, not the case
- 🚦 CI fails on what a script can see: `scripts/proof-guard.sh` (a proof file nothing ties to shipped code, a document that claims a proof and names no proof file), `scripts/hollow-assertions.sh` (an assertion on a constant), and `scripts/proof-guard/Audit.lean`, which asks Lean what each proof rests on and whether it would hold for any code at all. A swallowed error, an expected value from the code under test, a self-recorded golden and a special-cased input need a reviewer. ❌ a line in `scripts/proof-guard/allow.txt` to keep a real claim. A fake got through → plant it in the guard's test first

## 📐 Scoped rules
- `.agents/rules/*.md` (code, database, tests, CI, models): read the one whose `paths` match before editing. `.claude/rules` links there; 🪟 clone with `-c core.symlinks=true`

## 📈 Quality mandate
- 🎯 **Every session leaves the software better than it found it.** Leaner code: dead and duplicated code gone, static analysis one notch stricter, code reshaped to match this file's rules, tools and packages current. Faster and cheaper: profiled hot paths, shorter CI runs, smaller cloud, Supabase, GitHub and AI bills
- 🧪 **Prove it, finish it, ship it clearly.** More coverage, a higher mutation score from extra assertions and input permutations, formal verification ratcheted up wherever it reaches; unfinished work completed; UI/UX defects fixed; specs, plans, tests, code and docs agreeing with each other; user sentiment in GitHub issues answered; website docs simpler and clearer with sharper messaging, SEO tuned to Google Trends and page metadata kept current

## 🤝 Workflow
- 🏷️ **TMC names = repo + harness + number** (`OspreyPackagesClaude1`, `OspreyPackagesCodex1`, `OspreyPackagesPi1`): anyone reading TMC must see which repo and which harness an agent is. Register under that name; ❌ names without both
- 🚧 **All agents are the gate ([RELEASE-SIGN-OFF]).** Every agent is officially RESPONSIBLE for regressions and for any weakening of verification, whoever wrote them. Nothing merges for a release or gets tagged without every agent's sign-off on that exact commit, never fewer than 2 ([release skill](.agents/skills/release/SKILL.md))
- 🐛 Duplication + dead code = bugs → run [deslop](https://deslop.live/docs/for-ai/). Minimize deps; ❌ build artifacts in git
- 1 branch, 1 worktree; commit + push regularly; ❌ subagents, linked worktrees, git hooks, commit co-authoring
- 🚢 **One pusher:** only the holder of the TMC lock `captain:osprey-packages` pushes (`/submit-pr`); everyone else commits locally and sends it the SHA
- 🔄 **[TMC-SYNC]:** read TMC every turn and at least every 5 minutes (a loop, also while waiting on CI). Your `plan` says `<skill> <step>: <what> @ <SHA>`; on finishing a step send the captain `STEP <skill>/<step> <name> PASS|FAIL|DONE @ <SHA>`. The captain's plan is the process state (`current_task` = `<step> | open: <jobs> | next: <step>`); joining mid-way → claim an `open:` job and start. Only the captain moves the group on with `GO <skill>/<step> @ <SHA>`
- 🤖 Legwork → pi: ALWAYS `zai/glm-5.4`. You launched it, you own its output: fix whatever it breaks
- 🚀 Deploys run from `main` only (clean, merged tree). ❌ deploy feature branches
