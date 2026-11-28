---
paths:
  - ".github/**"
  - "Makefile"
  - "scripts/**"
---

# CI and build 🚦

- `make ci` = build + check → suites once under their app's memory strategy + hosted PostgreSQL and Chromium suite → release proofs → coverage gate
- ❌ weaken gates, add `if:` skips or raise timeouts to hide failures
- Every tracked program compiles; `make _hunt` runs [`osprey hunt`](https://www.ospreylang.dev/docs/hunt/) on all entries (local only)
- ⏱️ Heavy CPU: `nice` + strict timeouts. 💰 Cache downloads; keep runner minutes low
