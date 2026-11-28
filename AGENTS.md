# AGENTS.md 📦

**Osprey package manager:** `osprey-pkg` CLI, registry API (folder + hosted Cloud Run on Supabase), registry website, VS Code workspace. 🌐 <https://nimblesite.github.io/osprey-packages/>

## 🐦 Osprey
- 📖 [docs](https://www.ospreylang.dev/docs/) · [types](https://www.ospreylang.dev/docs/types/) · [functions](https://www.ospreylang.dev/docs/functions/) · [operators](https://www.ospreylang.dev/docs/operators/) · [keywords](https://www.ospreylang.dev/docs/keywords/) · [stdlib](https://www.ospreylang.dev/docs/stdlib/) · [effects](https://www.ospreylang.dev/docs/effects/) · [spec](https://www.ospreylang.dev/spec/) · [releases](https://www.ospreylang.dev/docs/releases/)
- 🤖 [Python flavor for AI](https://www.ospreylang.dev/docs/python/for-ai/) · [formal verification](https://www.ospreylang.dev/docs/proofs/formal-verification/) · [hunt](https://www.ospreylang.dev/docs/hunt/) · [package manager](https://www.ospreylang.dev/docs/package-manager/) · [install](https://www.ospreylang.dev/docs/installation/)

## 🏗️ Architecture & Toolchain
- 🗄️ Backend = Osprey + Supabase + GCP (❌ Rust)
- 🧱 DB = [DataProvider Migrations](https://dataprovider.tech/docs/migrations/) (`src/manager/ops/supabase/migrations/schema.yaml`); ❌ SQL/DDL files. Data access = `schema.yaml` `functions:` only (❌ DataProvider/LQL/ad-hoc queries in app code)
- 🚢 Releases = signed intent for a commit in the bound GitHub repo; registry fetches it (`[PACKAGE-HOSTED-PUBLISH-FLOW]`)
- 🧠 Memory (never a matrix, see `Makefile`): CLI = GC, API = ARC, WASM = ARC
- 📦 `make _toolchain` installs SHA-256 pinned Osprey (`scripts/osprey-toolchain.sh`) into `target/osprey`; bump tag there for newer releases. ❌ ospreylang checkouts/edits here
- 🎯 `make help` first. Specs + plans in `docs/`; cite IDs (`// Implements [GROUP-TOPIC]`)

## 🔒 Safety
- 🔐 Supply-chain integrity always: hashes, locks, trust never fail open; ❌ backdooring packages, ❌ loosening ownership model. Memory safety + security first; attack first
- 🛑 Never panic, abort or exit: use `Result` or handled effects. ❌ fake zero/empty values
- ✅ Every tracked program compiles; formally verify where possible; `make _hunt` runs [`osprey hunt`](https://www.ospreylang.dev/docs/hunt/) on all entries

## 🧪 Tests & CI
- ✅ Long E2E use-case tests (unit tests only for isolation). Test before fix; ❌ weaken/skip/delete red tests
- 💯 `scripts/coverage-thresholds.json` only goes ⬆️
- 🚦 `make ci` = build + check → suites once under their app's memory strategy + website check → coverage gate. ❌ weaken gates, `if:` or timeouts

## ✍️ Code
- 🐛 Duplication + dead code = bugs → run [deslop](https://deslop.live/docs/for-ai/). Minimize deps; ❌ build artifacts in git
- 📏 Files < 500 LOC, functions < 20 LOC; pure, immutable, expressions > statements; drop inferable Osprey types
- 🧾 JSON = `registry::Json` / `JsonRead` / `Canonical` (`src/manager/core/src`) ONLY (❌ builtin `json*`, ❌ `@osprey/json`)
- 🗺️ Models = declare in [typeDiagram](https://typediagram.dev/docs/language-reference.html) and **code-generate** from them (❌ hand-written models); Mermaid, ❌ ASCII art

## 🤝 Workflow
- 1 branch, 1 worktree; commit + push regularly; ❌ subagents, linked worktrees, git hooks, commit co-authoring
- ⏱️ Heavy CPU: `nice` + strict timeouts. 🤖 Legwork → pi: ONLY `zai/glm-5.4` or `kimi-coding/k3.1-pro`
- 🚀 Deploys run from `main` only (clean, merged tree). ❌ deploy feature branches
