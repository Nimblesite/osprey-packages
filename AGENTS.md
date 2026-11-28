# AGENTS.md 📦

**Osprey package manager:** `osprey-pkg` CLI, registry API (folder + hosted Cloud Run on Supabase), registry website, VS Code workspace. 🌐 <https://nimblesite.github.io/osprey-packages/>

## 🐦 Osprey
- 📖 [docs](https://www.ospreylang.dev/docs/) · [types](https://www.ospreylang.dev/docs/types/) · [functions](https://www.ospreylang.dev/docs/functions/) · [operators](https://www.ospreylang.dev/docs/operators/) · [keywords](https://www.ospreylang.dev/docs/keywords/) · [stdlib](https://www.ospreylang.dev/docs/stdlib/) · [effects](https://www.ospreylang.dev/docs/effects/) · [spec](https://www.ospreylang.dev/spec/) · [releases](https://www.ospreylang.dev/docs/releases/)
- 🤖 [Python flavor for AI](https://www.ospreylang.dev/docs/python/for-ai/) · [formal verification](https://www.ospreylang.dev/docs/proofs/formal-verification/) · [hunt](https://www.ospreylang.dev/docs/hunt/) · [package manager](https://www.ospreylang.dev/docs/package-manager/) · [install](https://www.ospreylang.dev/docs/installation/)

## 🏗️ Architecture & Toolchain
- 🗄️ Backend = Osprey + Supabase + GCP (❌ Rust)
- 🚢 Releases = signed intent for a commit in the bound GitHub repo; registry fetches it (`[PACKAGE-HOSTED-PUBLISH-FLOW]`)
- 🧠 Memory (never a matrix, see `Makefile`): CLI = GC, API = ARC, WASM = ARC
- 📦 `make _toolchain` installs SHA-256 pinned Osprey (`scripts/osprey-toolchain.sh`) into `target/osprey`; bump tag there for newer releases. ❌ ospreylang checkouts/edits here
- 🎯 `make help` first. Specs + plans in `docs/`; cite IDs (`// Implements [GROUP-TOPIC]`)

## 🔒 Safety
- ✅ Formally verify where possible
- 🔐 Supply-chain integrity always: hashes, locks, trust never fail open; ❌ backdooring packages, ❌ loosening ownership model. Memory safety + security first; attack first

## 📐 Scoped rules
- Path-scoped rules live in `.agents/rules/` (Osprey code, database, tests, CI, models); `.claude/rules` is a git symlink to it. Read the matching file before editing those paths
- 🪟 Windows: clone with `git clone -c core.symlinks=true` (Developer Mode on) so the symlinks check out as links

## ✍️ Code
- 🐛 Duplication + dead code = bugs → run [deslop](https://deslop.live/docs/for-ai/). Minimize deps; ❌ build artifacts in git

## 🤝 Workflow
- 1 branch, 1 worktree; commit + push regularly; ❌ subagents, linked worktrees, git hooks, commit co-authoring
- 🤖 Legwork → pi: ONLY `zai/glm-5.4` or `kimi-coding/k3.1-pro`
- 🚀 Deploys run from `main` only (clean, merged tree). ❌ deploy feature branches
