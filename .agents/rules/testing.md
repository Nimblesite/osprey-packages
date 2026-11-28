---
paths:
  - "src/manager/**/tests/**"
  - "src/manager/cli/e2e/**"
  - "scripts/coverage*"
---

# Tests 🧪

- Long E2E use-case tests: many inputs, many assertions. Unit tests only when isolation needs them
- Write the failing test before the fix. ❌ weaken, skip or delete a red test
- 💯 `scripts/coverage-thresholds.json` only goes ⬆️
