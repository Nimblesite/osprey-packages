---
name: ci-prep
description: Runs this repo's full CI suite locally, alongside the PR's CI, fastest checks first, and fixes every failure at its root without ever holding a push. Use before pushing, while a PR's CI runs (/submit-pr), when CI is red, or when the user says "fix ci". Pass --failing to start from the GitHub logs.
---
# CI Prep 🚦

🔄 **[TMC-SYNC](../../../AGENTS.md):** read TMC every 5 minutes; joining mid-way → read the captain's plan, claim an `open:` job, start now; report each step to the captain, move only on its `GO`.

1. 🔴 `--failing` → `gh run view <id> --log-failed` for EVERY failed job; list every failure (test, file, line, error)
2. 📖 Read `.github/workflows/*.yml` in full. ❌ assume the steps
3. ⚡ Fastest first: deslop, format, lint and analysis, compile; then tests shortest first, each under `time` (`make ci` then `make canary`, or your assigned jobs' targets)
4. 🔧 A red → run just that test, fix the root cause, rerun it, send the captain the SHA at once; the suite keeps running. ❌ suppressions, skipped tests, dropped assertions, weaker gates
5. 🪟 A step this machine can't run → say so, run the nearest equivalent, read its CI log
6. 📋 Post: "<check> PASS|FAIL <SHA> <minutes>"
