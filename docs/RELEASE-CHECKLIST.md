# CafeChaska Week 4 Safe Release Checklist

Follow this exact deployment order so live cafes experience **zero downtime** and **zero broken SSE / login / QR flows**.

> **CRITICAL:** Verify Vercel **Preview** environment variables (`DATABASE_URL` / `POSTGRES_URL`) point to a **Neon Dev/Staging branch** — never Production.

---

## 1. Pre-Deploy Database Preparation

1. **Take a Neon Snapshot / Backup Branch** of Production in the Neon Console (`backup-pre-week4-YYYY-MM-DD`).
2. **Dry-run migrations first** (from `apps/web` pointing at your target Neon branch):
   ```bash
   npm run migrate -- --dry-run
   ```
3. **Run migration `008_orders_stream_index.sql` manually FIRST** (before shipping Week 4 code to Production):
   ```bash
   npm run migrate
   ```
   - Confirm `008_orders_stream_index.sql` created `idx_orders_cafe_updated_id_asc` cleanly (`_migrations` table records it automatically).
   - Keep `002_foreign_keys.sql` gated until `npm run report-orphans` reports `0` orphan rows (`npm run migrate -- --include-fks`).
4. **Reset any legacy default passwords (if not already rotated):**
   ```bash
   node scripts/reset-default-passwords.mjs --dry-run
   node scripts/reset-default-passwords.mjs
   ```

---

## 2. Vercel Environment Variables Review

Confirm these optional/recommended Week 4 variables in Vercel Project Settings (all have safe backward-compatible defaults if omitted):

| Variable | Recommended / Default | Purpose |
| --- | --- | --- |
| `MENU_CACHE_SECONDS` | `30` (default) | CDN cache `s-maxage` for public QR menu & categories (`0` disables caching) |
| `ORDER_RATE_LIMIT_TABLE_MAX` | `30` (default) | Max public orders per table per 10-minute window |
| `ORDER_CODE_SECRET` | Unset (uses `JWT_SECRET` HMAC fallback) | Optional dedicated HMAC secret for rotating daily 4-digit counter codes |
| `NEXT_PUBLIC_SITE_URL` | `https://your-production-domain` | Canonical origin for `sitemap.xml`, `robots.txt`, and OpenGraph metadata |

Keep SaaS flags `SIGNUP_ENABLED=false` and `BILLING_ENABLED=false` unless you have completed staging tests for onboarding and Razorpay webhooks (see `docs/RUNBOOK-saas.md`).

---

## 3. Deploy & Post-Deploy Smoke Checks

1. Merge the reviewed PR into `main` (or promote the verified build in Vercel).
2. Wait for Vercel Deployment status **Ready**.
3. Run read-only & non-destructive smoke checks:
   - `GET /api/health` returns `200 OK`.
   - `GET /robots.txt` shows `Disallow: /superadmin/` and `/scan/`.
   - `GET /sitemap.xml` includes public pages only (`/login`, `/signup`, `/contact`, legal routes).
   - `GET /manifest.webmanifest` returns `200 OK`.
   - Customer QR scan loads menu (`Cache-Control: public, s-maxage=30, stale-while-revalidate=60` on active cafes).
   - Admin login -> Order Management opens live SSE stream cleanly (`0` console/CSP errors) and **Log out of all devices** revokes active sessions.

---

## 4. Rollback Plan

- **App Rollback:** In Vercel Dashboard -> Deployments -> select the previous healthy deployment -> **Instant Rollback**. Migration `008_orders_stream_index.sql` is purely additive (`CREATE INDEX IF NOT EXISTS`) and completely compatible with previous releases.
- **Database Rollback:** Only restore your pre-deploy Neon snapshot branch if catastrophic data corruption occurred (additive index `008` does not modify table data or schemas in a breaking way).
