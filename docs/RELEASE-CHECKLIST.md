# CafeChaska Safe Release Checklist

Follow this checklist for every production release to `main`.

> **CRITICAL:** Verify Vercel **Preview** environment variables (`DATABASE_URL` / `POSTGRES_URL`) point to a **Neon Dev/Staging branch** — never Production.

---

## 1. Pre-Deploy Checks & Database Preparation
- [ ] Pull Request targets `main` from a clean feature branch; GitHub Actions (`Web CI` `verify-web`) is 100% green (`npm audit --omit=dev --audit-level=high`, `lint`, `typecheck`, `migration-safety.test.js`, `vitest`, `build`).
- [ ] Any new SQL migrations are purely additive (`IF NOT EXISTS`), pass `migration-safety.test.js`, and keep backward compatibility with the currently running code (see [MIGRATION-POLICY.md](./MIGRATION-POLICY.md)).
- [ ] Release verified on **Vercel Preview + Neon Staging** (`APP_ENV_LABEL=staging`) per [STAGING.md](./STAGING.md).
- [ ] Fresh Neon Production branch snapshot created (`backup-pre-week4-YYYY-MM-DD`) before applying any schema change.
- [ ] Feature flags (`SIGNUP_ENABLED`, `BILLING_ENABLED`, `RUN_MIGRATIONS_ON_DEPLOY`) confirmed at intended values.
- [ ] Confirm Week 4 optional environment variables in Vercel **Production** (all default safely when unset):
  - `MENU_CACHE_SECONDS` (`30` default; `0` disables public menu caching)
  - `ORDER_RATE_LIMIT_TABLE_MAX` (`30` default per 10-minute table window)
  - `ORDER_CODE_SECRET` (optional dedicated HMAC secret; falls back to `JWT_SECRET`)
  - `NEXT_PUBLIC_SITE_URL` (`https://your-production-domain` for `sitemap.xml`, `robots.txt`, and `metadataBase`)

---

## 2. Deploy Execution (Run Migration `008` Manually First)
- [ ] **Run migration `008_orders_stream_index.sql` manually FIRST** before deploying Week 4 code:
  ```bash
  cd apps/web
  APP_ENV_LABEL=production npm run migrate -- --dry-run
  APP_ENV_LABEL=production npm run migrate
  ```
  (`002_foreign_keys.sql` stays skipped unless `npm run report-orphans` confirms zero blocking orphans.)
- [ ] Reset any legacy default passwords if not already rotated (`node scripts/reset-default-passwords.mjs --dry-run` then actual run).
- [ ] Merge PR into `main` cleanly (`--no-ff` or squash merge, never force-push).
- [ ] Watch **Vercel Dashboard → Deployments** until the `main` deployment reaches **`READY`**.

---

## 3. Post-Deploy Smoke Tests
- [ ] `GET /api/health` returns `200` (`{ status: "ok", time, version }`).
- [ ] `GET /api/health/deep` (with `x-health-token` if configured) returns `200` (`checks.database === "pass"`, `checks.migrations === "pass"`).
- [ ] `GET /robots.txt` (`Disallow: /superadmin/`, `/scan/`, `/api/`, `/dashboard`), `GET /sitemap.xml` (public pages only), and `GET /manifest.webmanifest` return `200`.
- [ ] Public pages (`/login`, `/privacy`, `/terms`, `/refund-policy`, `/contact`) return `200` with clean legal copy (no raw `{{...}}` placeholders).
- [ ] Unauthenticated protected endpoints (`/api/tables/CAFE001`, `/api/cafe/team`, `/api/cafe/settings`) return `401`.
- [ ] If `SIGNUP_ENABLED=false`, `POST /api/auth/signup` and `POST /api/auth/register` return `403`.
- [ ] Customer QR scan loads menu (`Cache-Control: public, s-maxage=30, stale-while-revalidate=60` on active cafes).
- [ ] Admin login -> Order Management opens live SSE stream (`0` console/CSP errors) and **Log out of all devices** revokes active sessions.
- [ ] Check Sentry (`environment:production`) for zero newly spiked 5xx errors in the first 15 minutes.

---

## 4. Instant Rollback (If Smoke Tests Fail)
1. **Flag Kill-Switch (0 downtime):** Set `SIGNUP_ENABLED=false` and `BILLING_ENABLED=false` if a newly toggled SaaS flag caused the issue.
2. **Vercel Instant Rollback:** Open **Vercel Dashboard → Deployments** → select the prior known-good `READY` deployment → click **Instant Rollback**. Migration `008_orders_stream_index.sql` is purely additive (`CREATE INDEX IF NOT EXISTS`) and safe for prior releases.
3. Never run destructive SQL to "undo" an additive migration during an incident; old code works safely against additive columns/indexes.
4. Follow [INCIDENT-RUNBOOK.md](./INCIDENT-RUNBOOK.md) if DB recovery is required.
