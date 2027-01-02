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
- **Pinned GitHub Actions:** `.github/workflows/ci.yml` pins `actions/checkout` and `actions/setup-node` to immutable commit SHAs and runs `npm audit --omit=dev --audit-level=high` plus explicit migration-safety checks alongside lint, typecheck, full test suite, and Next.js build using dummy CI env variables only.
- **Logical Backup Guard (`scripts/backup-db.mjs`):** Kept strictly manual/local (unscheduled), requires `APP_ENV_LABEL` + `DATABASE_URL` from environment, never prints connection credentials, and refuses any `--out-dir` inside the repository tree so `.dump` artifacts can never be committed accidentally. Primary production recovery relies on Neon PITR branching documented in `docs/RESTORE-DRILL.md`.

---

## 12. Release Notes (Week 3 Pre-Merge Refinements)
1. **Serialized Migration Locking (`scripts/migrate.mjs`, `scripts/deploy-migrate.mjs`):** Moved `_migrations` reads and `selectPendingMigrations` strictly *after* acquiring `pg_advisory_xact_lock` inside a single `Pool` connection's interactive transaction so concurrent builds or CLI runners cannot re-run migrations (`002_foreign_keys.sql` and `*.manual.*` remain skipped). Verified with a two-runner PGlite concurrency test.
2. **CI Workflow Hardening (`.github/workflows/ci.yml`):** Added top-level `permissions: contents: read`, per-ref `concurrency` (`cancel-in-progress: true`), and `timeout-minutes: 15` on `verify-web`, keeping every action SHA-pinned without production secrets.
3. **Conservative HSTS Rollout (`next.config.mjs`, `docs/PERFORMANCE.md`):** Lowered `Strict-Transport-Security` to `max-age=15552000` (180 days) without `includeSubDomains` or `preload`, leaving CSP and all other headers untouched, and documented criteria for raising HSTS later.
4. **Temporary Root Redirect (`vercel.json`):** Changed the `/` -> `/login` redirect from `permanent: true` to `permanent: false` so a future public marketing landing page is not blocked by cached `308` browser redirects.

---

## 13. Week 4 Quality — Public Menu Caching & Admin Freshness (Phase 1)
- **Public Menu Cache Policy (`MENU_CACHE_SECONDS`, default `30`):** Anonymous public reads on `GET /api/categories/[id]` and `GET /api/menu-items/[id]` emit `Cache-Control: public, s-maxage=30, stale-while-revalidate=60` (configurable via `MENU_CACHE_SECONDS`; setting `0` emits `no-store` and restores uncached behavior) with byte-identical JSON payloads.
- **Why `/api/tables/[id]/[tableId]` Remains `no-store`:** That endpoint returns payment destination fields (`upiId`, `upiPayeeName`) and daily `orderCodeRequired` status, so it is explicitly pinned to `Cache-Control: no-store`.
- **Admin Freshness Path:** `MenuManager` sends `?fresh=1`, `x-cafe-fresh: 1`, `cache: 'no-store'`, and auth headers/cookies so admin/staff reads hit a distinct URL key and always receive `Cache-Control: private, no-store` — price edits and Sold Out toggles appear immediately in admin screens and within `<= 30s` (or `MENU_CACHE_SECONDS`) on customer scans.
- **Suspended Cafes & Errors Never Cached:** Unverified/suspended cafes (checked via `isCafeAcceptingCustomerOrders`), empty/404 lookups, and 500 error responses emit `Cache-Control: no-store`.

---

## 14. Week 4 Quality — Two-Phase SSE Polling & Index `008` (Phase 2)
- **Two-Step Poll Without Protocol Change:** `pollSseOrderEvents` (`src/lib/sseCursor.ts`) preserves exact cursor (`updated_at_raw|id`), 5-second lookback overlap, `new-order` vs `order-updated` classification, and `mapOrder` JSON payloads while running a lightweight `(id, updated_at_raw)` pre-check first and fetching explicit `mapOrder` columns (omitting `payment_token_hash` and `idempotency_key`) only when unemitted rows exist.
- **Additive Index `008_orders_stream_index.sql`:** Added `CREATE INDEX IF NOT EXISTS idx_orders_cafe_updated_id_asc ON orders (cafe_id, updated_at ASC, id ASC)` without `CONCURRENTLY` so it executes safely inside transactional `migrate.mjs` runs.
- **Safe Load-Test Script:** `scripts/load-test-sse.mjs` uses Node built-in `fetch` with zero new dependencies and strictly refuses any target host other than `localhost` or `127.0.0.1`.

---

## 15. Week 4 Quality — Fake-Order Protection Safe Defaults (Phase 3)
- **Signup Default Only:** New cafes registered through `POST /api/auth/signup` receive `order_code_enabled = true` by default; pre-existing cafes remain untouched (`order_code_enabled` unchanged).
- **Dedicated `ORDER_CODE_SECRET` (Optional):** `deriveDailyOrderCode` reads `process.env.ORDER_CODE_SECRET` when set; when unset, it falls back identically to `${JWT_SECRET}:daily-order-code` so existing active daily codes do not change unexpectedly. **Note:** Setting or rotating `ORDER_CODE_SECRET` immediately changes that day's active 4-digit codes for cafes using this feature.
- **Configurable Table Rate Limit (`ORDER_RATE_LIMIT_TABLE_MAX`):** `POST /api/orders` defaults per-table order bursts to `30` per 10-minute window and honors valid integer overrides via `ORDER_RATE_LIMIT_TABLE_MAX`.
- **Staff Visibility Without New Endpoints:** `GET /api/auth/me` and SSR `loadAuthenticatedCafeSession` include `dailyOrderCode` when `orderCodeEnabled` is active and password/email checks are complete, allowing `OrderStatusHeader` to display today's 4-digit code to all order-viewing roles (`owner`, `manager`, `staff`).

---

## 16. Week 4 Quality — Self-Service Log Out of All Devices (Phase 4)
- **Strict Self-Only Revocation (`POST /api/auth/logout-all`):** Authenticated via `requireAuth` (including users on `mustChangePassword` or `emailVerificationRequired`) + `verifySameOrigin`. Explicitly rejects any mismatched `cafeId`/`userId` with `403`, increments `token_version` **only** for the caller's own row (`cafe_users.id = auth.user.id`, or `cafes.slug` only for an un-backfilled legacy owner), records `logout_all_devices` in `cafe_audit_logs` (no secrets), and clears the session cookie.
- **Role-Universal UI (`Sidebar.js`):** Placed "Log out of all devices" directly above "Logout" in the sidebar footer so `owner`, `manager`, and `staff` can all revoke their sessions even without access to owner-only Settings pages. Token lifetimes, cookie flags, and login flow remain unchanged.

---

## 17. Week 4 Phase 5 — Playwright E2E Harness via Loopback PGlite SQL Bridge
- **Local PGlite Bridge (`e2e/pglite-bridge-server.mjs`):** Rather than touching a remote database or relaxing production guards (`CAFECHASKA_TEST_SQL_BRIDGE_URL` throws if `NODE_ENV=production` or `VERCEL=1`), Playwright launches an in-memory PGlite SQL bridge bound to `127.0.0.1` alongside `next dev` with dummy `DATABASE_URL` and deterministic fixtures (`CAFE001`, active UPI, forced-password-change staff, active staff, and billing-suspended `CAFE_SUSP`).
- **Separate CI E2E Job (`.github/workflows/ci.yml`):** Kept `verify-web` (lint, typecheck, Vitest, build) blocking and added `e2e-web` as a separate job with `continue-on-error: true` so cold `next dev` / font-fetch timing variance on shared CI runners does not block merges while still running full E2E checks and uploading reports/traces.

---

## 18. Week 4 Phase 6 — Dependency Hygiene, SHA Pinning & Dependabot
- **Patch/Minor Updates (`apps/web/package.json`):** Updated minor/patch packages within existing majors (`next` 16.5.3, `eslint-config-next` 16.5.3, `tailwindcss` / `@tailwindcss/postcss` 4.3.5, `@types/react` 19.3.4, `eslint` 9.39.5, `@playwright/test` 1.66.1) plus `npm audit fix` (without `--force`) resolving the `playwright` SSL cert verification high advisory (`GHSA-7mvr-c777-76hp`) and `semver` ReDoS moderate advisory (`GHSA-rfgr-cjwv-66j6`), bringing `npm audit` to `0` vulnerabilities.
- **CI Workflow Hardening & Dependabot:** Pinned `actions/checkout`, `actions/setup-node`, and `actions/upload-artifact` to exact commit SHAs, merged Week 3 `npm audit` and `migration-safety.test.js` checks cleanly, and enabled `.github/dependabot.yml`.

---

## 19. Week 4 Phase 7 — Metadata, SEO, Manifest & Data Lifecycle
- **Metadata & Search Indexing (`layout.js`, `robots.js`, `sitemap.js`):** Configured `metadataBase`, title template, OpenGraph metadata (without broken image links), `robots.txt` disallowing `/superadmin/`, `/scan/`, `/api/`, and `/dashboard`, `sitemap.xml` listing public entry/legal routes only, and `noindex, nofollow` metadata on `/superadmin/**`, `/[cafe_slug]/**`, and `/scan/[cafe_slug]/[table_id]`. Middleware skips `/robots.txt`, `/sitemap.xml`, and `/manifest.webmanifest`.
- **Web App Manifest (`manifest.js`):** Added standalone PWA manifest pointing solely to verified existing icon asset `/globe.svg` in `public/`, with no offline service worker so QR menu freshness and auth semantics stay unchanged.
- **Lifecycle Documentation & Deep Audit Fixes (`docs/DATA-LIFECYCLE.md`, `README.md`, `docs/RELEASE-CHECKLIST.md`):** Documented retention guidance (with CA tax-retention review note), owner JSON export (`GET /api/cafe/export`), offboarding/deletion workflows, `_migrations` tracking, and resolved post-merge audit issues (entitlement unwrap, legacy suspension enforcement, read-only settings GET, self-hosted Tesseract workers, `ItemModal`/QR/SSE/cart/GST-void fixes, and `LEGAL_CONFIG`).


---

## 20. Launch Fixes Phase 1 — Online Payment Diagnosis, Fixes & Gateway Proposal
- **Customer UPI Payment (`upi.ts`, `OrderStatusView.js`, `claim-payment/route.js`):**
  - **Root Causes Diagnosed:**
    1. Universal `upi://pay?...` links fail or error on **iPhone (iOS Safari/Chrome)** (where GPay `tez://`, PhonePe `phonepe://`, and Paytm `paytmmp://` use app-specific schemes and gallery/intent limits reject P2P transfers above ₹2,000) and are non-actionable on **Desktop** browsers.
    2. Manual fallback lacked a direct **"Copy Amount"** helper alongside **"Copy UPI"** and **"Save QR"**.
  - **Fix Applied:** Added `detectClientDevicePlatform` and `buildUpiAppUris` in `src/lib/upi.ts` keeping `upi://pay?...` intact for Android while rendering app-specific buttons on iOS (`tez://`, `phonepe://`, `paytmmp://`), desktop QR-scan guidance, `Copy Amount`, and explicit fallback guidance. Submitting a UTR continues to transition solely to `payment_status = 'claimed'` (`Waiting for payment verification`); only staff via authenticated `PATCH /api/orders/[cafeId]/[orderId]/status` can mark `'paid'`.
- **Cafe SaaS Subscription (`razorpay.ts`, `/api/billing/*`, `settings/billing/page.js`):**
  - **Root Causes Diagnosed:**
    1. Missing `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` or upstream Razorpay errors threw generic `Error` objects resulting in opaque `500` responses instead of clear `503`/`502` responses, and `plans.razorpay_plan_id` defaulted to `''` with no env fallback (`RAZORPAY_PLAN_ID_STARTER` / `RAZORPAY_PLAN_ID_GROWTH`).
    2. `handleSubscribe` called `window.open(checkoutUrl)` *after* `await fetch(...)`, which mobile browsers and desktop popup blockers frequently suppress silently without displaying a clickable fallback URL.
  - **Fix Applied:** Added `RazorpayGatewayError`, `isRazorpayConfigured`, and `resolveRazorpayPlanId` (`dbPlanId` or `RAZORPAY_PLAN_ID_<PLAN>` env fallback), returned `razorpayConfigured` + `hasRazorpayPlan` in `/api/billing/status`, returned structured `503`/`502` codes from `/api/billing/subscribe` and `/api/billing/cancel`, and added an explicit clickable Checkout Ready card (`Open Razorpay Checkout` + `Open in Current Tab`) whenever popup blocking occurs. `/api/billing/webhook/route.js` remained untouched.
- **Proposal (Optional Future Upgrade — No New Gateway Added Now):** Direct P2P/VPA QR codes (`upi://pay`) cannot automatically notify servers on bank settlement, so staff must manually verify UTRs and NPCI caps P2P intent/gallery transfers (often ₹2,000). When ready to automate table-payment verification, we recommend **Razorpay Route (Linked Accounts + Dynamic QR / Payment Links)** using the *already-integrated* Razorpay account (`rzp` merchant onboarding per cafe with KYC, webhook-verified `qr_code.credited` / `payment_link.paid` -> `payment_status = 'paid'`), keeping direct cafe UPI QR as an optional zero-MDR mode.


---

## 21. Launch Fixes Phase 2 — Compact Thermal Receipt (80mm / 58mm) & Multi-Page Print Fix
- **Why Bills Printed Across 5 Pages Previously:** `@media print` in `globals.css` used `body * { visibility: hidden !important; }` which kept multi-screen hidden containers (`Sidebar`, `OrderManagementPage` order grid, and customer views) inside layout flow, plus `#printable-bill-sheet` used `position: absolute` which risked clipping multi-page receipts.
- **Thermal KOT-Style Fix (`PrintableBillModal.js`, `globals.css`):**
  - Portaled the active bill modal into `#printable-bill-portal` on `document.body` (`useSyncExternalStore` SSR-safe) and added `body:has(#printable-bill-portal) > *:not(#printable-bill-portal) { display: none !important; }` plus `position: static !important` on `#printable-bill-sheet`.
  - Added **58mm** (`54mm` printable width) alongside **80mm** (`72mm` printable width) and **A4** (`185mm`), keeping `80mm` as the compact default.
  - Restricted printed receipt output strictly to bill essentials (`cafe name`, `address`, `GSTIN`, `invoice number`, `date`, `table`, `items`, `tax`, `total`, `payment status`).
- **Additive Schema `009_cafe_address.sql`:** Added nullable `cafes.address` (`TEXT DEFAULT ''`) exposed cleanly in Settings, `/api/cafe/settings`, `/api/auth/me`, `/api/tables/[id]/[tableId]`, and `/api/orders/public/[orderId]` with `42703` backward-compatible fallbacks if migration `009` has not run yet.


---

## 22. Launch Fixes Phase 3 — Super-Admin Add Cafe, >250 Paging & Account Recovery
- **Server-Side Search & Paging Beyond 250 (`GET /api/superadmin/cafes`, `/superadmin` UI):** Replaced the hardcoded `LIMIT 250` + in-memory filter with SQL `ILIKE` search across cafe `slug`, `name`, and owner `email`, plus SQL `LIMIT`/`OFFSET` pagination (`page`, `pageSize` 10–100, `totalCount`, `totalPages`).
- **Transactional Cafe Provisioning (`POST /api/superadmin/cafes`, `/superadmin` UI):** Added **Add Cafe** (`cafeName`, `ownerName`, `email`, `phone`, `planCode`, trial/active mode) creating `cafes`, `cafe_users` (`role = 'owner'`), `subscriptions`, `platform_audit_logs`, and `cafe_audit_logs` in a single atomic transaction using a cryptographically random password (`bcrypt` cost 12, `must_change_password = true`, 72h expiry, never `password = slug`), shown once in the admin UI.
- **Email Unconfigured Error Clarity (`forgot-password`, `verify-email`):** `POST /api/auth/forgot-password` now returns HTTP `503` before any DB user lookup when `isEmailDeliveryConfigured()` is false (keeping anti-enumeration intact while clearly telling owners email recovery is unconfigured), and `/forgot-password` + `/[cafe_slug]/verify-email` display configuration/delivery failures loudly instead of swallowing them.
- **Expiring Super-Admin Fallback Password (`010_superadmin_temp_password.sql`, `issue_temp_password`):** Added `cafe_users.temp_password_expires_at` (`TIMESTAMPTZ`), re-authentication against `platform_admins.password_hash`, atomic rotation + `token_version` increment on both `cafe_users` and `cafes` (revoking all old sessions), forced password change (`must_change_password = true`), expiry enforcement on `/api/auth/login`, clearing expiry on password change/reset, and audit logging without secrets.


---

## 23. Launch Fixes Phase 4 — Performance, "1000-User Limit" Audit & Local Load Test
- **Code Audit Findings:** Confirmed **no hardcoded 1,000-user cap exists** anywhere in `apps/web/src`. Confirmed public menu caching (`src/lib/menuCache.ts` on `GET /api/categories/[id]` and `GET /api/menu-items/[id]`), two-phase SSE polling (`src/lib/sseCursor.ts`), and `008_orders_stream_index.sql` (`idx_orders_cafe_updated_id_asc`) were already present on `origin/main` and did not need rebuilding.
- **Real Scaling Constraints Identified:** Practical concurrency bounds come from (a) `POST /api/orders` `order-create-ip` (`40` orders / `5 min` per shared Wi-Fi NAT IP) and `order-create-table` (`30` / `5 min`), (b) Vercel plan function concurrency (especially long-lived SSE tabs with `maxDuration = 60`), and (c) Neon Compute Unit concurrency/CPU limits during uncached checkout & table bursts.
- **Local Load Benchmark (`scripts/load-test-local.mjs`, `docs/PERFORMANCE.md`):** Added a local `127.0.0.1` + PGlite HTTP benchmark covering menu reads, table lookups, two-phase SSE checks, and order writes; measured `270` requests at concurrency `25` (`193.13 req/s`, `0` errors) and recorded measured local metrics strictly separated from Vercel + Neon production estimates.


---

## 24. Launch Fixes Phase 5 — Unwanted / Removable Features Catalog
- **Zero Files Deleted:** Audited `apps/web/src`, `apps/web/public`, and `apps/web/scripts` and documented 8 candidate cleanup items in [REMOVABLE-FEATURES.md](file:///C:/Users/shivanshu.purohit/.gemini/antigravity/scratch/CafeChaska/docs/REMOVABLE-FEATURES.md) with verified call-site checks and removal risk ratings (`Low` to `High`) for founder sign-off prior to any deletion.


---

## 25. Launch Fixes Phase 6 — Daily Per-Cafe Inventory Module
- **Additive Schema (`011_daily_inventory.sql`):** Added `daily_inventory` scoped strictly per `cafe_id` and `entry_date` (`NUMERIC(12, 3)` quantities with `CHECK >= 0`, `used_stock`, `closing_over_available` anomaly boolean, and unique index `(cafe_id, entry_date, item_key)`).
- **Server RBAC (`PERMISSIONS.INVENTORY_MANAGE`):** Restricted strictly to **`owner`** and **`manager`** roles across `GET/POST /api/inventory/[cafeId]`, `GET /api/inventory/[cafeId]/export`, `Sidebar.js`, and `[cafe_slug]/layout.js` (`staff` receives HTTP `403` and route redirect).
- **Carry-Forward & Anomaly Rules (`src/lib/inventory.ts`):** Next day's `openingStock` automatically defaults to the latest prior `closingStock` per item, `purchasedStock` defaults to `0`, negative numbers are rejected (`400`), `used = opening + purchased - closing`, `closing > opening + purchased` flags cleanly for review, and CSV exports sanitize formula prefixes (`=`, `+`, `-`, `@`). Customer orders never auto-deduct inventory in this version.


---

## 26. Recipe-Based Auto-Inventory Deduction — Phase 1 Schema & Unit Helpers
- **Optional Feature Flag (`cafes.recipe_inventory_enabled`, default `false`):** Small cafes using only manual daily stock registers (`011`) are unaffected unless their owner explicitly enables recipe auto-deduction.
- **Additive Schema (`012_recipe_inventory.sql`):**
  - `ingredients`: per-cafe raw material master with strict base units (`'g' | 'ml' | 'pcs'`), `current_stock`, and `low_stock_threshold`. Allowing negative `current_stock` balances (while blocking negative inputs in purchases/wastage/counts) prevents live customer orders from failing if physical audits drift.
  - `menu_item_recipes`: unique `(cafe_id, menu_item_id, ingredient_id)` mapping with `quantity_per_unit > 0` in the ingredient's `base_unit`.
  - `stock_ledger`: append-only ledger (`purchase`, `order_deduct`, `order_cancel_reversal`, `wastage`, `physical_adjustment`) with a partial unique index on `(cafe_id, reason, ref_id)` for order deductions/reversals (`ref_id = <orderId>:<ingredientId>`) so duplicate order events can never double-deduct.
- **Unit Normalization (`src/lib/recipeInventory.ts`):** Converts `kg -> g` (×1000), `l`/`litre -> ml` (×1000), and `dozen -> pcs` (×12), rejecting incompatible dimensions or non-positive quantities.


---

## 27. Recipe-Based Auto-Inventory Deduction — Phase 2 Admin UI, SOP Mapping & Stock Ledger
- **Strict Owner/Manager RBAC:** All routes (`/api/inventory/[cafeId]/ingredients`, `/ingredients/[ingredientId]`, `/recipes`) enforce `verifySameOrigin` + `requireAuth(..., PERMISSIONS.INVENTORY_MANAGE)` (`staff` gets HTTP `403`, cross-cafe IDs blocked).
- **Ledger-Backed Stock Changes:** Every ingredient opening balance (`> 0`), purchase bill (`kg/g`, `l/ml`, `dozen/pcs` normalized via `convertToBaseUnit`), wastage entry, and physical stock count writes an append-only row to `stock_ledger` with signed `change_qty` and `balance_after` in the same database transaction.
- **Physical Count Variance:** Reconciling actual count computes `variance = actual - theoretical` (`shortage` | `excess` | `matched`) and records a `physical_adjustment` ledger row cleanly.
- **SOP Deletion Integrity:** Ingredients referenced by `menu_item_recipes` cannot be deleted (`409`) until removed from all SOP mappings.


---

## 28. Recipe-Based Auto-Inventory Deduction — Phase 3 Order Hooks & Idempotency
- **Single Deduction Trigger (`completed` OR `paid`, guarded by DB index):** Wired `syncRecipeInventoryOnOrderUpdate` (`src/lib/recipeOrderDeduction.ts`) into all order state transitions (`approve_payment`, `reject_payment`, and general `PATCH` status/payment updates in `src/app/api/orders/[cafeId]/[orderId]/status/route.js`). Deduction activates strictly when `cafes.recipe_inventory_enabled = true`.
- **Two-Layer Idempotency:** Every deduction writes `stock_ledger` with `reason = 'order_deduct'` and `ref_id = <orderId>:<ingredientId>`, protected by the partial unique index `idx_stock_ledger_order_idempotency` (`ON CONFLICT DO NOTHING`), and updates `ingredients.current_stock` only if the corresponding `stock_ledger` row was newly inserted in the same transaction. Transitioning an order from `paid` -> `preparing` -> `ready` -> `completed` never double-deducts.
- **Cancel Reversal:** Cancelling an order that already triggered `order_deduct` automatically restores the deducted quantities via `order_cancel_reversal` rows keyed on the same `<orderId>:<ingredientId>` uniqueness index, so repeated cancel calls remain idempotent.
- **Graceful Degradation:** Missing migration (`42703` / `42P01`) skips recipe deduction safely so order processing never fails during staggered rollouts.


---

## 29. Super-Admin Phase 1A — TOTP 2FA & Immutable Audit Log Foundation (`feat/superadmin-2fa`)
- **Strict Scope & Multi-Tenant Isolation:** Implemented ONLY Phase 1A (TOTP 2FA + single-use backup codes + immutable audit foundation + CLI recovery). Cafe auth (`JWT_SECRET`, `/login`, `/signup`), orders, GST math, UPI/Razorpay, and CSP were untouched.
- **Additive Schema (`014_superadmin_2fa_and_audit.sql`):** Added `totp_secret_enc`, `totp_enabled`, `totp_last_used_step`, and `totp_enabled_at` to `platform_admins` (reusing existing `is_active` and `token_version`); created `platform_admin_backup_codes`; added `before_state`, `after_state`, and self-referential `reverts_log_id` to `platform_audit_logs`; and added a PostgreSQL `BEFORE UPDATE OR DELETE` trigger enforcing true append-only immutability.
- **TOTP Secret Encryption (`src/lib/platformTotp.ts`):** Encrypted Authenticator secrets at rest using AES-256-GCM keyed from server-only `TOTP_ENCRYPTION_KEY` (32 bytes, hex or base64). Missing/invalid `TOTP_ENCRYPTION_KEY` on an enrolled admin fails closed (`503`) at Step 1 login, Step 2 verify, and active session verification — never bypassing 2FA.
- **Gradual Rollout Compatibility:** Both `POST /api/superadmin/login` and `verifyLivePlatformAdmin` fall back cleanly on SQLSTATE `42703` before migration `014` runs, and un-enrolled admins (`totp_enabled = false`) can still log in and see an enrollment banner prompting setup at `/superadmin/security`.
- **Two-Step Pre-Auth Token Isolation (`src/lib/platformAuth.ts`):** Password verification for enrolled admins sets a dedicated 5-minute `HttpOnly` cookie (`platform_2fa_pending`) with `scope: 'platform_preauth'` and `purpose: 'superadmin_2fa_pending'`, never issuing `platform_token`. Every `/api/superadmin/*` endpoint and `(protected)/layout.js` rejects pre-auth tokens (`401`), even if replayed inside `platform_token`.
- **Atomic Replay & Concurrency Safety (`POST /api/superadmin/2fa/verify`):** TOTP verification uses `otplib` (`epochTolerance: 30`) + an atomic writable CTE checking `totp_last_used_step < timeStep` and writing `2fa_login_verified` in one statement. Backup codes (`XXXXX-XXXXX`, 10 single-use codes stored as salted `SHA-256(adminId:code)` hashes) are consumed atomically via `UPDATE ... WHERE used_at IS NULL RETURNING id` paired with `2fa_backup_code_used` audit logging and persistent Postgres rate limiting (`platform-2fa-admin` + `platform-2fa-ip`).
- **Strict Transactional Audits & CLI Reset:** Added `writePlatformAuditLogTx(tx, ...)` (for `sql.transaction`) and `recordStrictPlatformAudit` (throwing on failure instead of swallowing errors). Added `apps/web/scripts/reset-platform-admin-2fa.mjs` with `APP_ENV_LABEL` + target host/`YES` confirmation to reset 2FA, invalidate unused backup codes, bump `token_version`, and log `2fa_reset_cli`.
- **Branch Base Note:** Branched from `origin/main` (`38673f9`) while PR #13 (`fix/hide-admin-entry`) was open; changes are strictly isolated to `/superadmin` and `014` so no conflicts occur with PR #13.


---

## 30. Super-Admin Phase 1B — Cafe Controls, Base 20 + Extra QR Quota & 6-Tab UI (`feat/superadmin-cafe-controls`)
- **Stacked Branch Topology:** Branched from `origin/feat/superadmin-2fa` (PR #14) so Phase 1B builds cleanly on Migration `014` (`before_state`, `after_state`, append-only trigger) and `writePlatformAuditLogTx`, with its PR targeting `feat/superadmin-2fa`.
- **Dynamic Param Preservation (`[slug]`):** Kept `[slug]` across `/api/superadmin/cafes/[slug]/*` and `/superadmin/cafes/[slug]` because `cafes.slug` is the multi-tenant key stored as `cafe_id` across `cafe_tables`, `cafe_users`, and `orders`, and Next.js App Router prohibits conflicting sibling param names. Added a clean redirect at `/superadmin/cafes` -> `/superadmin`.
- **Additive Schema & Grandfathered >20 Table Safety (`015_cafe_qr_quota.sql`, `src/lib/qrQuota.ts`):** Added `base_qr_limit` (default `20`, `CHECK >= 1`) and `extra_qr_quota` (default `0`, `CHECK >= 0`) to `cafes`, defaulting cleanly to `20 + 0` on `42703` pre-migration. `POST /api/tables/[id]` enforces `(SELECT COUNT(*) FROM cafe_tables) < effective_qr_limit` atomically inside `INSERT ... RETURNING *` (returning HTTP `403` `QR_QUOTA_EXCEEDED`), while never disabling or hiding existing tables on cafes that already had >20 tables prior to migration `015`.
- **Quota Visibility Without Breaking API Contract:** Exposed `X-QR-Used`, `X-QR-Base-Limit`, `X-QR-Extra-Quota`, and `X-QR-Limit` headers on `GET /api/tables/[id]` so the existing JSON array contract remains 100% intact while `table-management/page.js` displays live `used / limit` progress.
- **Transactional Audit Snapshots:** All Phase 1B mutations (`PATCH /api/superadmin/cafes/[slug]`, `POST/PATCH /users`, `PATCH /subscription`) require a mandatory audit `reason`, reject `platform_2fa_pending` tokens, execute inside `sql.transaction` with `writePlatformAuditLogTx`, and store exact `before_state` + `after_state` JSON snapshots ready for Phase 1C Revert.
- **6-Tab UI Scope Guard:** `/superadmin/cafes/[slug]` presents all 6 tabs cleanly (`Cafe Dashboard`, `Emp Management`, `Update Logs`, `Subscription Management`, plus read-only Phase 2 placeholders for `Payment Management` and `Report Section`), leaving Phase 1C Revert/KPIs and Phase 2 out of this PR.



---

## 31. Super-Admin Phase 1C — Atomic Optimistic Revert, Global Audit Logs & IST Dashboard (`feat/superadmin-revert-dashboard`)
- **Branch Base Note:** Branched from `origin/feat/superadmin-cafe-controls` (PR #15, stacked on PR #14 `feat/superadmin-2fa`) and merged `origin/main` (PR #13 `fix/hide-admin-entry`), because `feat/superadmin-2fa` and `feat/superadmin-cafe-controls` are still open PRs and Phase 1C builds directly on Migration `014`, `015`, `platform_audit_logs` diff snapshots, and `before_state`/`after_state`. PR #16 targets `main` and must be merged only after PR #14 and PR #15.
- **No-Mutation Computed Revert Tracking (`GET /api/superadmin/logs`):** Computed `is_reverted` and `reverted_by_log_id` dynamically via scalar subquery `(SELECT r.id FROM platform_audit_logs r WHERE r.reverts_log_id = l.id ...)` instead of updating original rows, respecting the Migration `014` append-only immutability trigger.
- **Single-CTE Atomic Optimistic Revert (`POST /api/superadmin/logs/[id]/revert`, `src/lib/superadminRevert.ts`):**
  - Restricts automatic revert strictly to `platform_update_qr_quota`, `platform_update_cafe_metadata`, `platform_suspend_cafe`, `platform_reactivate_cafe`, `platform_change_plan`, and `platform_extend_trial` when `before_state`, `after_state`, and `target_cafe_slug` are all present; rejects `revert`, auth/2FA, and user/reset-link actions with `400`.
  - Executes the already-reverted check (`reverts_log_id`), `FOR UPDATE` row lock on `cafes`, optimistic equality check against `after_state`, state restoration (including deleting `subscriptions` when restoring a legacy cafe with `hadSubscriptionRow === false`), and append of the new `action = 'revert'` audit entry inside **one atomic writable CTE**, returning `409 Conflict` under stale state or concurrent double-revert attempts.
- **IST KPIs & Revenue Precision (`GET /api/superadmin/dashboard`):** Aggregates `orders` with `AT TIME ZONE 'Asia/Kolkata'` boundaries and computes integer paise in PostgreSQL (`COALESCE(SUM(ROUND(total_amount * 100)) FILTER (...), 0)::bigint`) so UI rendering uses integer division (`formatInrFromPaise`) without float drift. Splits active paid cafes (`active`) cleanly from grandfathered cafes without a subscription row (`legacy`) so counts sum deterministically to `total`.
- **Dashboard vs Directory Routing:** Promoted `/superadmin` to the Platform KPI Dashboard + Alerts (`past_due` & trials expiring within 3 days) + Recent Activity Feed, and placed the Registered Cafes directory + onboarding form at `/superadmin/cafes` (`src/components/superadmin/SuperAdminCafesDirectory.js`), adding `Dashboard`, `Cafes`, and `Audit Logs` (`/superadmin/logs`) to the protected super-admin navigation bar.

---

## 32. Super-Admin Phase 2 — Multi-Admin RBAC, Cafe Payment Management & CSV/JSON Reports (`feat/superadmin-phase2-rbac-reports`)
- **Stacked Branch Topology:** Branched from `origin/feat/superadmin-revert-dashboard` (PR #16, stacked on PR #15 and PR #14) so Phase 2 builds directly on Phase 1A (`014`), Phase 1B (`015`), and Phase 1C (`dashboard` + global `logs` + `revert`), with PR #17 targeting `feat/superadmin-revert-dashboard`.
- **Additive Schema & Pre-016 Fallback (`016_platform_admin_roles.sql`, `src/lib/platformAuth.ts`):** Added `role TEXT NOT NULL DEFAULT 'super_admin' CHECK (role IN ('super_admin', 'support'))` to `platform_admins`. If migration `016` has not yet run (`42703`), `verifyLivePlatformAdmin` and `POST /api/superadmin/login` default authenticated admins to `'super_admin'` with `roleSchemaReady: false` so there is zero lockout during deploy rollouts.
- **Strict Server-Side RBAC Matrix:** Extended `requirePlatformAdmin(req, { allowedRoles })` and exported `requireSuperAdmin(req)`. `support` accounts retain read-only inspection across dashboard, cafes, employee lists, audit logs, payments, and reports, plus verified-email password reset dispatch (`generate_reset_link` / `send_reset_link`), while returning `403 Forbidden` on `/api/superadmin/users`, cafe onboarding (`POST /cafes`), metadata edits, QR quota changes, plan/trial/suspend/reactivate changes, cafe employee creation/deactivation, emergency temp password issuance, and audit log reverts. All endpoints continue rejecting `platform_2fa_pending` tokens with `401`.
- **Platform Admin Lifecycle & Lockout Guards (`/api/superadmin/users`, `/superadmin/users`):** New admin creation enforces OWASP/NIST 12-char password policy (`validateNewPassword`) and bcrypt cost 12, never returning hashes or TOTP secrets. Role switches and deactivations increment `token_version` immediately, block self-deactivation/self-demotion (`400`), and lock `platform_admins FOR UPDATE` inside a single CTE so concurrent requests can never deactivate or demote the last active `super_admin` (`409`).
- **Cafe Payment Management & Customer Reports (`GET .../payments`, `GET .../reports`, `src/lib/superadminReports.ts`):** Replaced both Phase 1B placeholders cleanly without modifying customer ordering, UPI/UTR, GST calculation, Razorpay checkout, or billing webhooks. Payment Management presents read-only SaaS subscription billing + `billing_events` + IST UPI/counter paise summaries; Report Section serves IST-bounded `orders`, `gst`, and `qr_utilization` reports in JSON preview, downloadable JSON, and formula-injection-sanitized CSV (`sanitizeCsvCell`) using integer paise arithmetic.


## 33. Pilot Batch 1 Security & Reliability Hardening (`fix/audit-batch1-pilot`)
- **Reset Script Stdout Redaction (`scripts/reset-default-passwords.mjs`):** Rotates `cafes` and `cafe_users` (`role = 'owner'`) atomically inside one `sql.transaction`, detects default slug passwords on either table, and redacts plaintext passwords from stdout by default unless `--print-passwords` is passed. Requires `--out-file=<external-path>` (written at mode `0600`, refusing paths inside the Git repository tree) or `--print-passwords` for non-dry runs so credentials are never printed to CI/terminal logs by default while still persisted crash-safely before updates execute.
- **Scoped Idempotent Retry Tokens (`017_batch1_hardening.sql`, `src/lib/paymentAudit.js`, `POST /api/orders`):** Stores `orders.idempotency_payload_hash` (canonical SHA-256 of sorted line items, quantities, payment method, customer name, and notes), rejects mismatched retry payloads with `409 Conflict`, caps cumulative quantity per `itemId` across duplicate cart lines at `99`, and only re-derives `paymentToken` on retries when the idempotency key has `>= 16` non-space chars (`>= 6` unique chars), the stored hash matches, and the order is within a 10-minute retry window. Fails closed (omits retry `paymentToken`) if `017` has not yet run on a row.
- **Consolidated Password Change & Multi-Role Reset (`src/lib/passwordChange.js`, `POST /api/auth/reset-password`):** Unifies `/api/auth/change-password` and `/api/cafe/password` behind one rate-limit bucket (`pw-change-fail-user` / `pw-change-fail-ip`), one `sql.transaction` updating `cafe_users` and updating `cafes` strictly when `role === 'owner'`, and shared `password_audit_logs` failure+success recording (always best-effort so audit DB errors never mask a committed change). `POST /api/auth/reset-password` uses one atomic writable CTE honoring verified `owner`/`manager`/`staff` reset tokens while mutating `cafes.password` exclusively for `owner`.
- **Trusted Origin Resolution (`src/lib/trustedOrigin.js`):** Replaces wildcard `*.vercel.app` and raw `Host` / `X-Forwarded-Host` header trust in QR/reset email links with `resolveTrustedFrontendOrigin(request)`, prioritizing validated `FRONTEND_URL`, allowing only exact `VERCEL_PROJECT_PRODUCTION_URL` / `VERCEL_URL` matches, and restricting loopback origins to `NODE_ENV !== 'production'`.
- **GST Invoice Eligibility Inside Row Lock (`src/lib/gstInvoice.ts`):** Requires `payment_status = 'paid'`, non-void status (`cancelled`/`canceled`/`rejected`/`expired`), and `o.gst_breakdown->>'enabled' = 'true'` inside `target_order ... FOR UPDATE OF o` so pre-GST historical orders and unpaid/void orders never consume sequential `INV-YYZZ-XXXXX` numbers, even under concurrent cancellation.

## 34. Pilot Batch 2 Security & Reliability Hardening (`fix/audit-batch2-hardening`)
- **Signup CAPTCHA Widget & Readiness Guard (`P1-2`, `src/lib/signupCaptcha.js`, `GET /api/auth/signup`, `POST /api/auth/signup`, `/signup`):** Computes `captchaRequired = Boolean(CAPTCHA_SECRET_KEY)` alongside `captchaProvider` (`turnstile` | `hcaptcha` | `recaptcha` | `'none'`) and `captchaSiteKey`. `GET /api/auth/signup` exposes widget configuration without leaking secrets and degrades cleanly (`signupEnabled = false`, `503` on POST) if `CAPTCHA_SECRET_KEY` is configured while `CAPTCHA_SITE_KEY` is missing or the provider is invalid. `next.config.mjs` CSP was intentionally kept untouched per Batch 2 scope: before enabling `CAPTCHA_SECRET_KEY` + `SIGNUP_ENABLED=true`, add the chosen CAPTCHA provider's script and frame origins (`https://challenges.cloudflare.com` for Turnstile, `https://js.hcaptcha.com` + `https://newassets.hcaptcha.com` for hCaptcha, or `https://www.google.com/recaptcha/` + `https://www.gstatic.com/recaptcha/` for reCAPTCHA) to `script-src` and `frame-src` in `next.config.mjs`.
- **Razorpay Webhook Ownership, Replay Guard & Manual Suspension (`P1-3`, `018_batch2_hardening.sql`, `POST /api/billing/webhook`, `/api/superadmin/cafes/[slug]/subscription`):** Removed insecure `OR c.slug = notes.cafe_slug` fallback in Razorpay webhook tenant lookup so events only resolve via strict `c.id = notes.cafe_id` (plus `cafe_slug` assertion when both exist) or exact `razorpay_subscription_id` match; rejected payloads with missing/`<= 0` `created_at` outside the replay window; added `subscriptions.suspended_by_admin BOOLEAN NOT NULL DEFAULT false` so Razorpay reactivation/payment webhooks clear gateway past-due halts without auto-unsuspending platform-suspended cafes; and enforced one atomic transaction for `reactivate` updates (`plan`, `status`, `suspended_by_admin = false`, `cafe_users.is_active`) while blocking gateway `subscription_id` tampering (`409`) when a non-cancelled subscription exists.
- **Hardened Legacy `/api/auth/register` (`P1-4`, `src/lib/cafeValidation.ts`, `src/lib/cafeProvisioning.ts`):** Added `REGISTRATION_SECRET` bearer/header gate (constant-time digest match, `503` when unset), canonical `RESERVED_CAFE_SLUGS` + strict `^[A-Z0-9][A-Z0-9-]{2,29}$` slug rules shared with self-serve signup, and moved legacy `/api/auth/register` onto transactional provisioning (`sql.transaction`) seeding a standard `trialing` (`TRIAL_DAYS`) subscription instead of `'legacy'` plus a `cafe_provisioned` audit log entry.
- **Recipe Inventory Locking & Sync Retry Hardening (`P1-12`, `018_batch2_hardening.sql`, `src/lib/recipeOrderDeduction.ts`):** Locked the ingredient row with `FOR UPDATE` inside `physical_count` CTEs before computing `closing - current` delta; acquired `SELECT id FROM orders ... FOR UPDATE` inside `deductOrderIngredients` / `reverseOrderIngredientDeduction` / `markOrderDeductionReverted` so concurrent completion vs cancellation serializes without phantom stock leaks; prevented `recordRecipeSyncFailure` from re-opening `'resolved'` rows or duplicating `'reverse'` failure rows; added `recipe_sync_failures.retry_locked_until TIMESTAMPTZ` lease + `FOR UPDATE` claiming in `retryFailedRecipeSync`; and enforced `PERMISSIONS.INVENTORY_MANAGE` (`owner`/`manager` only) on retry endpoints.
- **Vercel Blob Upload Hardening & Orphan Cleanup (`P1-13`, `src/lib/uploadMagicBytes.ts`, `POST /api/upload`, `menu-items/[id]`, `src/lib/cafeSettings.js`):** Expanded post-upload inspection to 4096 bytes with strict extension-to-MIME parity and active-content prefix blocking (`<script`, `<svg`, `<html`, `<!doctype`, `javascript:`, etc.), verified cafe scope + upload kind in `onUploadCompleted` before keeping a blob, keyed rate limiting primarily by `cafeSlug:userId` (`upload-user`, 40/10m, `includeIp: false`) with a generous IP cap (`upload-ip`, 200/10m), and added best-effort `del()` cleanup for cafe-owned Vercel Blob URLs on menu media/logo replacement or deletion. Tradeoff note: client uploads with `access: 'public'` remain temporarily reachable at their random URL between browser upload completion and `onUploadCompleted` deleting an invalid file; closing that window completely in a future infra pass requires migrating to a Vercel Blob private store behind an authenticated proxy route.

## 35. Batch 3 Audit Hardening & Operational Polish (`fix/audit-batch3-polish`)
- **CAPTCHA Exact HTTPS CSP Origins (`P2-3`, `apps/web/next.config.mjs`):** Derived `script-src` and explicit `frame-src` allowlists directly from `CAPTCHA_PROVIDERS` in `src/lib/signupCaptcha.js` (`challenges.cloudflare.com`, `js.hcaptcha.com`, `newassets.hcaptcha.com`, `www.google.com/recaptcha/`, `www.gstatic.com/recaptcha/`) without wildcards or broader `unsafe-*` rules (`connect-src 'self' https:` already permits HTTPS verification calls). Allowed all three exact provider origins unconditionally rather than gating on build-time `CAPTCHA_PROVIDER` env so switching providers or flipping `SIGNUP_ENABLED=true` in Vercel runtime env never gets blocked by stale build headers.
- **Same-Origin Trust Boundary & Razorpay Metadata (`P2-5`, `src/lib/serverAuth.js`, `src/lib/razorpay.ts`):** Unified `verifySameOrigin` origin derivation onto `resolveTrustedFrontendOrigin(request)` so production never falls back to arbitrary `Host` / `X-Forwarded-Host` headers when `FRONTEND_URL` is unset (continuing to permit configured `FRONTEND_URL`, exact `VERCEL_PROJECT_PRODUCTION_URL` / `VERCEL_URL` matches, and dev/test loopback hosts). Added `notes.cafe_id` alongside `notes.cafe_slug` during Razorpay subscription creation while keeping existing `subscriptions.cafe_slug` matching unchanged.
- **Bounded Exports & Truncation Metadata (`P2-6`, `/api/cafe/export`, `/api/inventory/[cafeId]/export`, `/api/superadmin/cafes/[slug]/reports`):** Added backward-compatible `limit` / `offset` (or `ordersLimit` / `ordersOffset`) pagination using `LIMIT + 1` lookahead to emit explicit truncation headers (`X-Orders-Truncated` / `X-Export-Truncated` / `X-Report-Truncated`, `nextOffset`) and JSON `pagination` metadata plus a UI warning banner in `CafeReportsTab.js` rather than appending non-CSV lines into CSV bodies.
- **Super-Admin Logout Token Revocation, Sentry Scrubber Compounds, `private, no-store` Headers, & Owner Email Sync (Batch 3 Group 4):**
  - `POST /api/superadmin/logout` now increments `platform_admins.token_version` before recording the logout audit so captured pre-logout super-admin JWT cookies cannot be replayed.
  - `sentryScrubber.ts` adds `'totp'`, `'backup'`, `'pin'`, `'key'`, and `'code'` to `SENSITIVE_WORD_SET` while keeping exact benign keys (`'code'`, `'statuscode'`, `'plancode'`, `'reasoncode'`) in `SAFE_EXACT_KEYS` so compound secret fields (`totpSecret`, `backupCode`, `backupCodes`, `pinCode`, `manualEntryKey`, `verifyCode`) are scrubbed without stripping error/HTTP status codes.
  - Added `Cache-Control: private, no-store` across authenticated session/profile, billing, team/temp-password, super-admin, and order-status API responses to prevent intermediary or browser back-button caching.
  - `PATCH /api/superadmin/cafes/[slug]` and `platform_update_cafe_metadata` revert in `superadminRevert.ts` now atomically keep `cafe_users` (`role = 'owner'`) synchronized (`email`, `email_verified_at`, `phone`, `phone_normalized`) alongside `cafes`. Remaining V1 items (`P2-1` private Blob store, `002_foreign_keys.sql`, `P2-2` orphan cleanup, global `orders(created_at)` index migration `019`, and `plans.limits.team` quota enforcement) stay deferred to dedicated PRs/runbooks.
- **P3 Code Hygiene, Secret Warnings & Documentation (Batch 3 Group 5):**
  - Replaced the `Math.random()` fallback inside `makeSubmissionKey()` (`useTableScanOrders.js`) with `crypto.getRandomValues` (16 random bytes / 32 hex chars) when `crypto.randomUUID` is unavailable.
  - Removed unguarded `console.log`/`console.error` diagnostics from `apps/web/src/app/login/page.js`.
  - Updated `apps/web/scripts/seed-neon.mjs` to redact generated credentials from stdout by default and support external `0600` `--out-file` output (reusing `validateOutFilePath`) and explicit `--print-passwords` opt-in.
  - Preserved the minimum `16`-char `JWT_SECRET` / `PLATFORM_JWT_SECRET` requirement so live sessions never break if an existing production secret is `16..31` chars, while emitting a one-time sanitized warning when `< 32` chars.
  - Updated `README.md` (`_migrations` `001`–`018` and all production env vars). Next.js 16 `middleware.js` -> `proxy.ts` migration and incremental `@ts-check`/`.ts` conversion on `.js` API routes are deferred to a separate DX PR to keep this security/hygiene PR small and easily reviewable.
