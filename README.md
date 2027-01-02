# Cafe Chaska — QR Table Ordering & Multi-Tenant Cafe SaaS Platform

Cafe Chaska is a multi-tenant QR table ordering, UPI payment verification, and cafe operations SaaS platform built with **Next.js 16 App Router** (`apps/web`), **Neon Postgres** (`@neondatabase/serverless`), and **Vercel Blob** (`@vercel/blob`).

---

## Architecture Overview

- **Public Customer Flow (`apps/web/src/app/scan/[cafe_slug]/[table_id]`):**
  - QR menu & category reads cached safely at CDN edge (`MENU_CACHE_SECONDS`, default `30s`) while invalidating/bypassing via `?fresh=1` for admins and keeping suspended/empty/table endpoints `no-store`.
  - Server-derived menu pricing, idempotent checkout (`idempotency_key`), optional daily 4-digit counter order codes, Pay-at-Counter, and Pay-via-UPI with 12-digit UTR claim + verification workflow (with late-UTR grace period).
  - GST-inclusive itemized bill & print/PDF view with per-cafe sequential GST invoice numbers.
- **Protected Cafe Admin & Staff RBAC (`apps/web/src/app/[cafe_slug]/*`):**
  - Roles (`owner`, `manager`, `staff`), forced password change on temporary passwords, OWASP/NIST passphrase policy, per-user `"Log out of all devices"` (`token_version` revocation), and persistent Postgres rate limiting.
  - Real-time Order Management via SSE (`/api/orders/[cafeId]/stream`) using two-phase `(id, updated_at)` change detection + composite DB index (`008_orders_stream_index.sql`).
  - Owner Dashboard KPIs (Asia/Kolkata buckets), Menu Management (Vercel Blob uploads + client-side OCR import + optional Gemini AI extraction), Table QR Management, UPI/GST Settings, Team Management, Email Verification & bounded JSON/CSV Data Export.
- **SaaS Onboarding & Platform Operations:**
  - Feature-flagged self-serve signup (`SIGNUP_ENABLED`), Razorpay subscriptions & transactional webhook processing (`BILLING_ENABLED`), transactional emails (`RESEND_API_KEY`), and isolated `/superadmin` console (TOTP 2FA, immutable audit logs, optimistic revert, RBAC, and bounded CSV/JSON reports).
- **Database & Migrations (`apps/web/migrations/`):**
  - Migrations are tracked in the **`_migrations`** table (`001` through `018`, with `002_foreign_keys.sql` excluded unless `--include-fks` is explicitly passed) and executed strictly via `npm run migrate` (zero runtime schema DDL in HTTP handlers).

---

## Environment Variables (`apps/web`)

Configure these in **Vercel Project Settings → Environment Variables** and locally in `apps/web/.env.local`. Never commit `.env*` files.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | **Yes** | — | Neon Postgres connection string (falls back to `POSTGRES_URL`). |
| `POSTGRES_URL` | Fallback | — | Alternative Postgres connection string checked if `DATABASE_URL` is unset. |
| `JWT_SECRET` | **Yes** | — | Random secret (>=16 chars enforced, 32+ strongly recommended) signing cafe admin JWTs, retry tokens, and fallback daily order codes. |
| `PLATFORM_JWT_SECRET` | **Yes** (`/superadmin`) | — | Dedicated random signing secret (>=16 chars enforced, 32+ recommended) for `/superadmin` operator sessions. |
| `TOTP_ENCRYPTION_KEY` | **Yes** (2FA) | — | 32-byte hex key (64 chars) for AES-256-GCM encryption of platform admin TOTP secrets at rest (`014_superadmin_2fa_and_audit.sql`). |
| `BLOB_READ_WRITE_TOKEN` | **Yes** (uploads) | — | Vercel Blob read/write token for `/api/upload` magic-byte-verified uploads. |
| `APP_ENV_LABEL` | **Yes** (DB CLI) | — | Safety gate required by DB CLI scripts (`migrate`, `seed`, `reset`, `purge`) to match target Neon host (`production` vs `staging`). |
| `MENU_CACHE_SECONDS` | Optional | `30` | `s-maxage` CDN cache TTL for active public cafe menu/category GETs (`0` disables edge caching). |
| `ORDER_RATE_LIMIT_TABLE_MAX` | Optional | `30` | Maximum public orders allowed per table per 10-minute window. |
| `ORDER_CODE_SECRET` | Optional | Derived from `JWT_SECRET` | Dedicated HMAC secret for daily 4-digit counter order codes. |
| `SIGNUP_ENABLED` | Optional | `false` | Enables self-serve cafe signup (`/signup`, `POST /api/auth/signup`). |
| `BILLING_ENABLED` | Optional | `false` | Enforces subscription/trial entitlements & Razorpay checkout. |
| `TRIAL_DAYS` | Optional | `14` | Free trial length in days for new signups. |
| `BILLING_GRACE_DAYS` | Optional | `7` | Grace window after `past_due` billing before suspension. |
| `RESEND_API_KEY` | Optional | — | Resend API key for owner email OTPs, password resets, and notifications. |
| `MAIL_FROM` | Optional | — | Verified sender address (e.g., `"Cafe Chaska <no-reply@yourdomain.com>"`). |
| `RAZORPAY_KEY_ID` | Optional | — | Razorpay API key ID for SaaS subscriptions. |
| `RAZORPAY_KEY_SECRET` | Optional | — | Razorpay API key secret. |
| `RAZORPAY_WEBHOOK_SECRET` | Optional | — | Secret verifying incoming `POST /api/billing/webhook` signatures. |
| `CAPTCHA_PROVIDER` | Optional | Auto-detected | Optional explicit CAPTCHA widget provider (`turnstile`, `hcaptcha`, `recaptcha`) paired with `NEXT_PUBLIC_CAPTCHA_SITE_KEY`. |
| `NEXT_PUBLIC_CAPTCHA_SITE_KEY` | Optional | — | Public site key rendered by the `/signup` CAPTCHA widget when enabled. |
| `CAPTCHA_SECRET_KEY` | Optional | — | Server-side CAPTCHA verification secret (fails closed if set without valid `CAPTCHA_VERIFY_URL`). |
| `CAPTCHA_VERIFY_URL` | Optional | — | CAPTCHA verification endpoint URL paired with `CAPTCHA_SECRET_KEY`. |
| `CRON_SECRET` | Recommended | — | Bearer secret protecting `/api/cron/cleanup` scheduled maintenance invocations. |
| `HEALTH_CHECK_TOKEN` | Optional | — | Optional token protecting verbose diagnostics on `/api/health`. |
| `SENTRY_DSN` | Optional | — | Server Sentry DSN for scrubbed error reporting (disabled when unset). |
| `NEXT_PUBLIC_SENTRY_DSN` | Optional | — | Browser Sentry DSN for scrubbed client error reporting (disabled when unset). |
| `SENTRY_TRACES_SAMPLE_RATE` | Optional | `0.05` | Optional Sentry performance trace sample rate (`0` to `1`). |
| `GEMINI_API_KEY` | Optional | — | Server-only Google Gemini API key for `POST /api/menu/ai-extract`. Never expose via `NEXT_PUBLIC_*`. |
| `REGISTRATION_SECRET` | Optional | — | Server-only secret for legacy `POST /api/auth/register`. Leave unset in production. |
| `FRONTEND_URL` | Recommended | Fail-closed in prod | Canonical public origin (comma-separated allowed origins optional) for QR generation, `Origin`/CSRF checks, `robots.txt`, and `sitemap.xml`. |
| `NEXT_PUBLIC_SITE_URL` | Optional | Falls back to `FRONTEND_URL` | Canonical public URL for Next.js metadata (`metadataBase`, `sitemap.xml`, `robots.txt`). |
| `NEXT_PUBLIC_API_URL` | Optional | `""` (same-origin) | Optional API base URL override for client components. |
| `NEXT_PUBLIC_BASE_URL` | Optional | `""` | Optional client-side origin override. |
| `CAFECHASKA_TEST_SQL_BRIDGE_URL` | **Test-only** | — | Loopback HTTP bridge URL for local PGlite E2E runs (`127.0.0.1`). Throws if `NODE_ENV=production` or `VERCEL=1`. |
| `CAFECHASKA_TEST_SQL_BRIDGE_TOKEN` | **Test-only** | — | Shared token for the loopback PGlite E2E bridge. |

---

## Database Migrations & Safe Deploy Order

All migrations live in `apps/web/migrations/` (`001` through `018`, with `002_foreign_keys.sql` excluded from auto-runs) and record applied versions in `_migrations`:

```bash
cd apps/web

# 1. Dry-run pending migrations safely
APP_ENV_LABEL=production npm run migrate -- --dry-run

# 2. Apply additive migrations (001, 003..018 — requires host confirmation)
APP_ENV_LABEL=production npm run migrate

# 3. Check for orphan rows before enforcing foreign keys
npm run report-orphans

# 4. Apply 002_foreign_keys.sql ONLY after zero orphans are confirmed
APP_ENV_LABEL=production npm run migrate -- --include-fks
```

---

## Local Development, Unit/SQL Tests & Playwright E2E

1. **Install dependencies:**
   ```bash
   cd apps/web
   npm ci
   ```
2. **Run lint, typecheck, and Vitest (PGlite real-SQL + unit tests using dummy `DATABASE_URL`):**
   ```bash
   npm run lint
   npm run typecheck
   npm test
   npm run build
   ```
3. **Run Playwright End-to-End Tests (local PGlite SQL bridge, zero external DB needed):**
   ```bash
   npx playwright install chromium   # one-time browser install
   npm run test:e2e
   ```
   `npm run test:e2e` launches `apps/web/e2e/run-e2e.mjs`, which starts an isolated in-memory PGlite SQL bridge on `127.0.0.1:4399`, seeds fixtures, boots `next dev` on `127.0.0.1:3100`, runs all 6 critical E2E user journeys, and shuts down cleanly.
4. **Local SSE Load Test (loopback only):**
   ```bash
   node scripts/load-test-sse.mjs --url=http://127.0.0.1:3100 --cafe=CAFE001 --clients=10 --duration=10 --token=<JWT>
   ```
   (`scripts/load-test-sse.mjs` refuses any non-`localhost`/`127.0.0.1` target.)

---

## Operations & Architecture Documentation

- [`DECISIONS.md`](./DECISIONS.md) — Architectural decisions across Week 3 & Week 4.
- [`DEPLOY.md`](./DEPLOY.md) — Pre-launch Neon backup, password rotation, and migration walkthrough (Hinglish).
- [`docs/RELEASE-CHECKLIST.md`](./docs/RELEASE-CHECKLIST.md) — Week 4 release ordering (run migration `008` first) and rollback steps.
- [`docs/PERFORMANCE.md`](./docs/PERFORMANCE.md) — Measured local PGlite SSE benchmarks and production scaling estimates.
- [`docs/DATA-LIFECYCLE.md`](./docs/DATA-LIFECYCLE.md) — Retention policy, CA tax-record review guidance, JSON export, and deletion SOPs.
- [`docs/RUNBOOK-saas.md`](./docs/RUNBOOK-saas.md) — SaaS onboarding, Razorpay webhooks, CAPTCHA, and platform admin runbook.
