# CafeChaska SaaS Foundation — Architecture & Product Decisions

This document records security, schema, and product decisions made while implementing SaaS Foundation (Phases 1–5) on branch `feat/saas-foundation`.

---

## 1. Zero New Dependencies Policy
- **Decision:** Keep existing `package.json` dependencies untouched (`fetch` + `node:crypto` + already-installed `zod`, `bcryptjs`, `jsonwebtoken`, `lucide-react`).
- **Rationale:** Reduces supply-chain risk and avoids churn before stabilization. Both Resend email delivery (`emailProvider.ts`) and Razorpay Subscriptions REST + webhook HMAC-SHA256 verification (`razorpay.ts`) are small, thin `fetch` / `crypto.timingSafeEqual` wrappers.

---

## 2. Phase 1 — Multi-User Accounts, RBAC & Sessions (`003_cafe_users_and_roles.sql`)
- **Backward-Compatible Owner Fallback:** `003` backfills one `'owner'` user row (`username = 'owner'`) per existing cafe reusing `cafes.password`. `serverAuth.js` checks `cafe_users` first and falls back to `cafes.password` / `cafes.token_version` only while a cafe lacks a `cafe_users` row, ensuring zero disruption before or during rollout.
- **Login UX:** Existing `Cafe ID + Password` owners leave `username` blank, which defaults to `'owner'`. Managers and staff supply their username.
- **Permission Matrix:** Enforced server-side via `requireAuth(request, { cafeId, permission })` and mirrored in Sidebar/Settings UI:
  - `owner`: full access (settings, UPI, GST, billing, team, menu, categories, tables, orders, dashboard, data export).
  - `manager`: dashboard, orders, payment approval, menu, categories, tables (blocked from billing, team, UPI, settings, GST, password changes).
  - `staff`: view orders, update order/payment statuses, approve/reject payments, toggle menu item Sold Out status (`isAvailable` only on `PUT /api/menu-items/[id]`). Blocked from price/description edits, deletes, uploads, table management, dashboard revenue, and settings.
- **Audit Attribution:** `payment_verified_by` and `cafe_audit_logs` record `"<Actor Name> (<role>) [<userId>]"`, `actor_user_id`, and `actor_role`.

---

## 3. Phase 2 — Owner Contact Verification & Forgot-Password (`004_owner_contact_and_reset_tokens.sql`)
- **Email Provider Abstraction:** `src/lib/emailProvider.ts` sends via Resend when `RESEND_API_KEY` and `MAIL_FROM` are set. When unset, it logs a server warning without throwing and records `status = 'skipped_unconfigured'` in `email_outbox`. Outbox stores delivery metadata only — never OTPs, reset URLs, or passwords.
- **Verification & Reset Security:**
  - Owner email verification uses a CSPRNG 6-digit code stored as a SHA-256 hash (`10m` TTL, max `5` verification attempts).
  - Unverified emails can **never** receive a password reset link.
  - Forgot-password always returns the same HTTP 200 generic message with uniform pre-hashing (`hashSecretToken`) to prevent Cafe ID / email enumeration.
  - Reset links expire in `30` minutes, are single-use (`used_at` guarded in `UPDATE ... WHERE used_at IS NULL`), enforce `validateNewPassword()`, increment `token_version` (invalidating all sessions), clear sibling unused reset tokens, and notify the owner by email.
  - Staff and manager passwords are reset exclusively by the owner from *Settings → Team & Roles* (not email reset).

---

## 4. Phase 3 — Self-Serve Onboarding & Subscription Billing (`005_plans_subscriptions_and_onboarding.sql`)
- **Default-OFF Feature Flags:** `SIGNUP_ENABLED` and `BILLING_ENABLED` both default to `false` so deploying this release does not alter existing cafes' flows.
- **Grandfathered Legacy Cafes:** `005` backfills every pre-existing cafe onto plan code `'legacy'` with status `'active'`. Entitlement checks treat `'legacy'` cafes as always active and never lock them out.
- **Plan Pricing Placeholders:** Seeded Starter (`₹499/mo`) and Growth (`₹999/mo`) rows in `plans` use placeholder pricing and empty `razorpay_plan_id`. Operators update pricing, limits JSON, and `razorpay_plan_id` directly in DB when going live.
- **Configurable Trial & Grace Windows:** `TRIAL_DAYS` defaults to `14` days; `BILLING_GRACE_DAYS` defaults to `7` days for `past_due`.
- **CAPTCHA Hook:** Optional `CAPTCHA_SECRET_KEY` (the single CAPTCHA secret env var across code and docs) + required `CAPTCHA_VERIFY_URL` enables server-side challenge verification on `POST /api/auth/signup`. If `CAPTCHA_SECRET_KEY` is set without a valid HTTPS `CAPTCHA_VERIFY_URL` (or if verification fails/errors), signup fails closed (`503`/`400`).
- **Atomic Transactions & Trial Uniqueness (`007_signup_and_verification_guards.sql`):** Both `POST /api/auth/signup` and `POST /api/billing/webhook` execute inside one atomic `sql.transaction(...)` so mid-flight failures roll back completely (leaving zero partial signup rows and leaving `billing_events` unrecorded for Razorpay retries). `trial_claims` enforces unique email and normalized phone numbers, while unverified self-serve accounts (`email_verification_required = true`) are blocked from admin features and customer ordering until completing 6-digit OTP verification.
- **Payment Source of Truth & Isolation:** Razorpay Subscriptions money settles to the platform's Razorpay account and is completely isolated from cafes' own customer UPI QR settings. Browser callbacks are never trusted; only `POST /api/billing/webhook` activates/suspends subscriptions using raw-body HMAC-SHA256 `timingSafeEqual`, 24-hour max webhook age check, atomic `billing_events` `provider_event_id` deduplication, and `last_webhook_at` out-of-order protection.
- **Suspended Cafe Behavior:** Read-only admin access (`402` on writes), full JSON export (`GET /api/cafe/export`) always allowed, and public customer checkout returns `403` `"This cafe is temporarily unable to take online orders"`. Data is never auto-deleted.

---

## 5. Phase 4 — Platform Super-Admin (`005b_platform_admins.sql`)
- **Migration Ordering Choice:** The platform-admin migration is named `005b_platform_admins.sql` so it runs cleanly after `005` while keeping `006_gst_invoice_counters.sql` at number `006`.
- **Strict Auth Isolation:** Platform operators authenticate via `/superadmin/login` against `platform_admins` using separate cookie `'platform_token'` (`4h` TTL) and separate `PLATFORM_JWT_SECRET` (minimum 16 chars; never falls back to cafe `JWT_SECRET`). `requireAuth` rejects `scope === 'platform'` tokens and `requirePlatformAdmin` rejects cafe tokens.
- **Zero Sensitive Customer/Cafe Secret Exposure:** Platform endpoints return aggregate counts (`orderCount`, `activeUserCount`) and subscription metadata only — never password hashes, reset tokens, UPI IDs, or customer names/orders. Password recovery requires the cafe owner to have a verified email on file (`400` otherwise) and sends the one-time 30-minute reset link directly to that verified email via `emailProvider` without ever displaying the link/token in the superadmin response or UI.

---

## 6. Phase 5 — Legal Pages & Sequential GST Invoice Numbers (`006_gst_invoice_counters.sql`)
- **Legal Notice — Lawyer Review Required:** The pages at `/privacy`, `/terms`, `/refund-policy`, and `/contact` contain **DRAFT - must be reviewed by a lawyer before launch** (also placed as a top-of-file code comment in those page files, hidden from public UI) with placeholders `{{COMPANY_NAME}}`, `{{ADDRESS}}`, `{{SUPPORT_EMAIL}}`, and `{{GRIEVANCE_OFFICER}}`. Replace every placeholder and obtain formal legal review before enabling public self-serve signup.
- **GST Tax & Invoice Number Format — CA Review Required:** Existing GST-inclusive calculation math in `lib/gst.ts` was left untouched. Sequential invoice numbers use format `INV-<YYZZ>-<00001>` (14 characters, e.g., `INV-2627-00001`, staying within CGST Rule 46's 16-character ceiling), partitioned per cafe and Indian financial year (April 1–March 31 in `Asia/Kolkata` IST). Numbers are assigned atomically and immutably on first bill generation via a single PostgreSQL CTE (`FOR UPDATE OF o` + `ON CONFLICT DO UPDATE`). **Note:** A Chartered Accountant (CA) must confirm exact prefix/series rules applicable to each cafe's registration before commercial tax filing.


---

## 7. Week 3 Production Readiness — Sentry & Structured Logging (Phase 1)
- **Dependency Version:** Added `@sentry/nextjs@11.28.0` (`--save-exact`) only, without upgrading any existing dependency. Version `11.28.0` explicitly supports Next.js 16 (`peerDependencies.next: "^14.0 || ^15.0.0-rc.0 || ^16.0.0-0"`).
- **Sentry v11 Privacy Configuration:** `@sentry/nextjs` v11 replaced the top-level `sendDefaultPii` flag with `dataCollection`. Server, edge, and client SDK initializations explicitly disable `userInfo: false`, `cookies: false`, `httpHeaders: false`, `httpBodies: []`, and `urlQueryParams: false`, plus run our recursive `beforeSend` and `beforeBreadcrumb` scrubber (`src/lib/sentryScrubber.ts`).
- **No-Op When Unset:** Sentry is initialized only when `SENTRY_DSN` (server/edge) or `NEXT_PUBLIC_SENTRY_DSN` (browser) is set, and `withSentryConfig` in `next.config.mjs` runs only when `SENTRY_AUTH_TOKEN` is set. Zero Replay integrations are enabled, and `tracesSampleRate` defaults to `0.05` (`SENTRY_TRACES_SAMPLE_RATE`).
- **Logger Severity Boundary:** `captureServerError` (`src/lib/logger.ts`) logs 4xx client/business outcomes as `warn` without sending them to Sentry, and emits single-line redacted JSON for unexpected 5xx failures.

---

## 8. Week 3 Production Readiness — Health Probes & Daily Cleanup Cron (Phase 2)
- **Fast Liveness vs Deep Health (`404` Hidden When Unset):** `GET /api/health` is completely DB-free (`{ status, time, version }`). `GET /api/health/deep` requires `x-health-token` matching `HEALTH_CHECK_TOKEN` via SHA-256 + `crypto.timingSafeEqual`, returning `404` when `HEALTH_CHECK_TOKEN` is unset so unconfigured endpoints are not advertised, and `401` on mismatch when configured.
- **Cleanup Cron Fail-Closed & Strictly Scoped:** `GET /api/cron/cleanup` fails closed (`401`) whenever `CRON_SECRET` is unset or `Authorization: Bearer ...` mismatches, is scheduled daily at `03:00 UTC` (`0 3 * * *`) in `apps/web/vercel.json`, and deletes in batches of `500` ONLY expired `rate_limits`, used or >7-day-expired `password_reset_tokens`, and >90-day-old `email_outbox` rows. Business tables are never touched.

---

## 9. Week 3 Production Readiness — Staging Guards & Advisory-Locked Migrations (Phase 3)
- **`APP_ENV_LABEL` Script Guard:** Every database script (`migrate.mjs`, `deploy-migrate.mjs`, `reset-default-passwords.mjs`, `seed-neon.mjs`, `seed-staging.mjs`, `create-platform-admin.mjs`, `report-orphans.mjs`, and `backup-db.mjs`) enforces `APP_ENV_LABEL` (`production | staging | development`), refuses cross-environment execution against `VERCEL_ENV`, and unconditionally blocks seed scripts in `production`.
- **Auto-Migration on Deploy (Default OFF):** `package.json` runs `node scripts/deploy-migrate.mjs && next build`. When `RUN_MIGRATIONS_ON_DEPLOY !== 'true'` or `VERCEL_ENV !== 'production'`, `deploy-migrate.mjs` is an instant zero-DB no-op. When explicitly enabled in production with `APP_ENV_LABEL=production`, it acquires a transaction-scoped advisory lock (`pg_advisory_xact_lock(94827163)`) compatible with `@neondatabase/serverless` `sql.transaction(...)`, excludes `002_foreign_keys.sql` and `*.manual.sql`, and fails the build on any SQL error so the previous ready deployment remains live.

---

## 10. Week 3 Production Readiness — Region, Function Limits & Security Headers (Phase 4)
- **Region Pinning (`bom1`):** Set `"regions": ["bom1"]` (Mumbai) in `apps/web/vercel.json`. Neon DB should be co-located in `aws-ap-south-1` (Mumbai) — or both moved to Singapore (`sin1` + `aws-ap-southeast-1`) — documented in `docs/PERFORMANCE.md` without failing builds on region mismatch.
- **Function Timeouts (`maxDuration`):** Set `maxDuration = 60` on `/api/orders/[cafeId]/stream` (above its `45s` poll loop) and `/api/menu/ai-extract`, and `maxDuration = 30` on `/api/menu/bulk-import` and `/api/upload`. **Assumed Vercel Plan Limits:** Assumes Vercel Hobby with Fluid Compute enabled (supports up to `300s`) or Vercel Pro (`maxDuration` up to `300s`–`800s`). **Owner must verify against their active Vercel plan** before production load (standard Hobby without Fluid Compute caps functions lower).
- **Security Headers & `security.txt`:** Added `Strict-Transport-Security: max-age=63072000; includeSubDomains` alongside existing `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin` without modifying `Content-Security-Policy` (required by `tesseract.js` / `pdfjs-dist`). Added `apps/web/public/.well-known/security.txt` with contact/domain placeholders.

---

## 11. Week 3 Production Readiness — CI Hardening, Backup Guards & Release Discipline (Phase 5)
- **Pinned GitHub Actions:** `.github/workflows/ci.yml` pins `actions/checkout` (`11bd71901bbe5b1630ceea73d27597364c9af683` / `v4.2.2`) and `actions/setup-node` (`49933ea5288caeca8642d1e84afbd3f7d6820020` / `v4.4.0`) to immutable commit SHAs and runs `npm audit --omit=dev --audit-level=high` plus explicit migration-safety checks alongside lint, typecheck, full test suite, and Next.js build using dummy CI env variables only.
- **Logical Backup Guard (`scripts/backup-db.mjs`):** Kept strictly manual/local (unscheduled), requires `APP_ENV_LABEL` + `DATABASE_URL` from environment, never prints connection credentials, and refuses any `--out-dir` inside the repository tree so `.dump` artifacts can never be committed accidentally. Primary production recovery relies on Neon PITR branching documented in `docs/RESTORE-DRILL.md`.

---

## 12. Release Notes (Week 3 Pre-Merge Refinements)
1. **Serialized Migration Locking (`scripts/migrate.mjs`, `scripts/deploy-migrate.mjs`):** Moved `_migrations` reads and `selectPendingMigrations` strictly *after* acquiring `pg_advisory_xact_lock` inside a single `Pool` connection's interactive transaction so concurrent builds or CLI runners cannot re-run migrations (`002_foreign_keys.sql` and `*.manual.*` remain skipped). Verified with a two-runner PGlite concurrency test.
2. **CI Workflow Hardening (`.github/workflows/ci.yml`):** Added top-level `permissions: contents: read`, per-ref `concurrency` (`cancel-in-progress: true`), and `timeout-minutes: 15` on `verify-web`, keeping every action SHA-pinned without production secrets.
3. **Conservative HSTS Rollout (`next.config.mjs`, `docs/PERFORMANCE.md`):** Lowered `Strict-Transport-Security` to `max-age=15552000` (180 days) without `includeSubDomains` or `preload`, leaving CSP and all other headers untouched, and documented criteria for raising HSTS later.
4. **Temporary Root Redirect (`vercel.json`):** Changed the `/` -> `/login` redirect from `permanent: true` to `permanent: false` so a future public marketing landing page is not blocked by cached `308` browser redirects.
