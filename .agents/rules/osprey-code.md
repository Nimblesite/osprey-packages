---
paths:
  - "**/*.osp"
---

# Osprey code ✍️

- 📏 Files < 500 LOC, functions < 20 LOC; pure, immutable, expressions > statements; drop inferable types
- 🛑 Never panic, abort or exit: return `Result` or use handled effects. ❌ fake zero/empty values
- 🧾 JSON = `registry::Json` / `JsonRead` / `Canonical` (`src/manager/core/src`) ONLY. ❌ builtin `json*`, ❌ `@osprey/json`
- ✅ Formally verify where possible ([proofs](https://www.ospreylang.dev/docs/proofs/formal-verification/))
- 🧱 Data access = `schema.yaml` `functions:` only. ❌ DataProvider/LQL/ad-hoc SQL in app code
