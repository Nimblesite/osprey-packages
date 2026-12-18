---
paths:
  - ".github/**"
  - "Makefile"
  - "scripts/**"
---

# CI and build 🚦

- `make ci` = build + check → suites once under their app's memory strategy + hosted PostgreSQL and Chromium suite → release proofs → coverage gate
- ❌ weaken gates, add `if:` skips or raise timeouts to hide failures
- 🚫 Released Osprey only [PACKAGE-RELEASED-OSPREY]: CI, deploy and scripts use the pinned release archive and registry packages; ❌ clone/fetch/codeload/archive/build anything from the `Nimblesite/osprey` source tree. Sole exception: `scripts/packages/issue-graph.sh` [PACKAGE-ISSUE-GRAPH]
- ⚡ Analysis runs once per revision; test jobs depend on Build only, never on Analysis. Deploy reuses the PR's verified result instead of rerunning every job
- Every tracked program compiles; `make _hunt` runs [`osprey hunt`](https://www.ospreylang.dev/docs/hunt/) on all entries (local only)
- ⏱️ Heavy CPU: `nice` + strict timeouts. 💰 Cache downloads; keep runner minutes low
