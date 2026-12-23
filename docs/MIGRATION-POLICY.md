# CafeChaska Database Migration Policy

All schema changes must preserve **zero downtime** across rolling Vercel deployments and protect live orders, payments, and tenant data.

---

## 1. Expand / Contract Rule

Every deployment's Next.js code MUST remain compatible with **both the previous schema and the new schema** during rollout:

1. **Expand First (Additive Only):**
   - Add new tables (`CREATE TABLE IF NOT EXISTS ...`) and nullable or defaulted columns (`ALTER TABLE ... ADD COLUMN IF NOT EXISTS ...`).
   - Add indexes with `CREATE INDEX IF NOT EXISTS`.
   - Never rename columns, change existing column types in-place, drop columns, drop tables, or `TRUNCATE` in the same release that uses old queries.
2. **Code Rollout:**
   - Ship application code that handles missing new columns gracefully when needed and writes both legacy and new fields where backward compatibility matters.
3. **Contract Later (Separate Future Release):**
   - Destructive cleanup (dropping deprecated columns/tables) happens ONLY in a dedicated later migration after all active deployments and rollback targets stop reading them, and only with explicit maintainer sign-off.

---

## 2. Strictly Forbidden in Regular Migrations

Our migration lint suite (`tests/migration-safety.test.js`) fails automatically if any migration file introduces:
- `DROP TABLE`
- `DROP COLUMN`
- `TRUNCATE`
- Unguarded `DELETE` statements (`DELETE FROM` without strict scope)

Manual or foreign-key migrations (`002_foreign_keys.sql`, `*.manual.sql`) are **excluded** from `RUN_MIGRATIONS_ON_DEPLOY` and default `npm run migrate`, and may only run explicitly after running `npm run report-orphans`.

---

## 3. Environment Label & Advisory Locking

- Every migration script (`migrate.mjs`, `deploy-migrate.mjs`) enforces `APP_ENV_LABEL` (`production | staging | development`) and cross-checks it against `VERCEL_ENV`.
- Concurrent deploys acquire a transaction-scoped Postgres advisory lock (`pg_advisory_xact_lock(94827163)`) inside each migration transaction so parallel builds cannot apply migrations concurrently.
- When `RUN_MIGRATIONS_ON_DEPLOY=true` (`VERCEL_ENV=production`, `APP_ENV_LABEL=production`), any migration error fails the Next.js build so the previous deployment stays live.

---

## 4. Per-Release Rollback Procedure

1. **Code Issue (Schema Additive):** Because migrations do not drop or alter existing columns destructively, trigger **Vercel Instant Rollback** to the previous ready deployment immediately. The older code continues running cleanly against the expanded schema.
2. **Migration Issue:**
   - Stop further builds (`RUN_MIGRATIONS_ON_DEPLOY=false`).
   - Inspect `_migrations` and Neon logs.
   - Because all automated migrations are additive, data remains intact; follow [RESTORE-DRILL.md](./RESTORE-DRILL.md) to restore a timestamped Neon branch if data corruption occurred.
