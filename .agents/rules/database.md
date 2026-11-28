---
paths:
  - "src/manager/ops/supabase/**"
---

# Database 🧱

- Schema = [DataProvider Migrations](https://dataprovider.tech/docs/migrations/) in `src/manager/ops/supabase/migrations/schema.yaml`. ❌ SQL/DDL files
- App code reaches data only through the `functions:` declared here, each with explicit `executeRoles`
- Forced RLS decides every write
