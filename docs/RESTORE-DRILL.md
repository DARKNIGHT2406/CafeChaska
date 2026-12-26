# CafeChaska Database Restore Drill (`RESTORE-DRILL.md`)

Run this drill periodically against **staging** so recovery is muscle memory before an actual incident.

---

## 1. Check Neon Point-in-Time Restore (PITR) Window

1. Open **Neon Console → CafeChaska Project → Settings → Storage & History Retention**.
2. Check your active plan's **Restore Window** (Neon Free typically retains `6`–`24` hours; Launch / Scale retains `7`–`30` days).
3. Record the oldest available timestamp so operators know the maximum recovery horizon.

---

## 2. Restore Production to a New Timestamped Neon Branch

1. Open **Neon Console → Branches → Create Branch**.
2. Select Parent Branch: **`main` / `production`**.
3. Under **Data**, select **Past state (Time Travel / PITR)** and pick the exact timestamp just *before* the accidental write/corruption (in UTC).
4. Name the branch `restore-yyyy-mm-dd-hhmm` and click **Create**.
5. Copy the new branch's **Pooled Connection String**. (Creating a Neon branch does **not** touch the live `production` branch.)

---

## 3. Verify Row Counts & Schema Integrity Before Swapping

Connect read-only (`psql` or Neon SQL Editor on the `restore-...` branch) and run:

```sql
SELECT 'cafes' AS tbl, COUNT(*) FROM cafes
UNION ALL SELECT 'cafe_users', COUNT(*) FROM cafe_users
UNION ALL SELECT 'orders', COUNT(*) FROM orders
UNION ALL SELECT 'menu_items', COUNT(*) FROM menu_items
UNION ALL SELECT 'subscriptions', COUNT(*) FROM subscriptions
UNION ALL SELECT 'billing_events', COUNT(*) FROM billing_events
UNION ALL SELECT 'gst_invoice_counters', COUNT(*) FROM gst_invoice_counters
UNION ALL SELECT '_migrations', COUNT(*) FROM _migrations;

SELECT id, applied_at FROM _migrations ORDER BY id DESC LIMIT 5;
SELECT slug, COUNT(*), MAX(created_at) AS latest_order FROM orders GROUP BY slug ORDER BY latest_order DESC LIMIT 10;
```
*(Fix `cafe_id` in the last query: `SELECT cafe_id, COUNT(*), MAX(created_at) AS latest_order FROM orders GROUP BY cafe_id ORDER BY latest_order DESC LIMIT 10;`)*

Confirm row counts, recent orders, and latest `_migrations` match expectations before cutting traffic over.

---

## 4. Swap Connection String & Verify Health

1. Open **Vercel Dashboard → `cafe-chaska` → Settings → Environment Variables (`Production`)**.
2. Update `DATABASE_URL` and `POSTGRES_URL` (and unpooled variants if configured) to the verified `restore-...` branch connection string, **or** promote the restored branch in Neon Console if your workflow uses Neon's primary branch endpoint.
3. Trigger **Redeploy** of the current production deployment (without cache if needed).
4. Verify:
   - `GET /api/health` → `200`
   - `GET /api/health/deep` (with `x-health-token`) → `200`, `checks.database === "pass"`, `checks.migrations === "pass"`
   - Spot-check one cafe login + one QR table menu load.

---

## 5. Expected Recovery Time Objective (RTO)

- **Neon PITR Branch Creation:** ~`5–30` seconds (copy-on-write snapshot branching).
- **Row-Count Sanity Verification:** ~`2–3` minutes.
- **Vercel Env Swap + Redeploy:** ~`1–2` minutes.
- **Total Expected RTO:** ~**`5–10` minutes** end-to-end.

---

## 6. Optional Local Logical Backup (`scripts/backup-db.mjs`)

For offline archives (requires local `pg_dump`, never committed inside the repo):

```bash
cd apps/web
APP_ENV_LABEL=production node scripts/backup-db.mjs --out-dir=/path/outside/repo/cafechaska-backups
```
- The script refuses to run without `APP_ENV_LABEL` + `DATABASE_URL`, never logs the URL credentials, and refuses any `--out-dir` inside the repository.
