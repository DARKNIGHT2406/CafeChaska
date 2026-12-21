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

## 7. Week 4 Quality — Public Menu Caching & Admin Freshness (Phase 1)
- **Public Menu Cache Policy (`MENU_CACHE_SECONDS`, default `30`):** Anonymous public reads on `GET /api/categories/[id]` and `GET /api/menu-items/[id]` emit `Cache-Control: public, s-maxage=30, stale-while-revalidate=60` (configurable via `MENU_CACHE_SECONDS`; setting `0` emits `no-store` and restores uncached behavior) with byte-identical JSON payloads.
- **Why `/api/tables/[id]/[tableId]` Remains `no-store`:** That endpoint returns payment destination fields (`upiId`, `upiPayeeName`) and daily `orderCodeRequired` status, so it is explicitly pinned to `Cache-Control: no-store`.
- **Admin Freshness Path:** `MenuManager` sends `?fresh=1`, `x-cafe-fresh: 1`, `cache: 'no-store'`, and auth headers/cookies so admin/staff reads hit a distinct URL key and always receive `Cache-Control: private, no-store` — price edits and Sold Out toggles appear immediately in admin screens and within `<= 30s` (or `MENU_CACHE_SECONDS`) on customer scans.
- **Suspended Cafes & Errors Never Cached:** Unverified/suspended cafes (checked via `isCafeAcceptingCustomerOrders`), empty/404 lookups, and 500 error responses emit `Cache-Control: no-store`.

---

## 8. Week 4 Quality — Two-Phase SSE Polling & Index `008` (Phase 2)
- **Two-Step Poll Without Protocol Change:** `pollSseOrderEvents` (`src/lib/sseCursor.ts`) preserves exact cursor (`updated_at_raw|id`), 5-second lookback overlap, `new-order` vs `order-updated` classification, and `mapOrder` JSON payloads while running a lightweight `(id, updated_at_raw)` pre-check first and fetching explicit `mapOrder` columns (omitting `payment_token_hash` and `idempotency_key`) only when unemitted rows exist.
- **Additive Index `008_orders_stream_index.sql`:** Added `CREATE INDEX IF NOT EXISTS idx_orders_cafe_updated_id_asc ON orders (cafe_id, updated_at ASC, id ASC)` without `CONCURRENTLY` so it executes safely inside transactional `migrate.mjs` runs.
- **Safe Load-Test Script:** `scripts/load-test-sse.mjs` uses Node built-in `fetch` with zero new dependencies and strictly refuses any target host other than `localhost` or `127.0.0.1`.

---

## 9. Week 4 Quality — Fake-Order Protection Safe Defaults (Phase 3)
- **Signup Default Only:** New cafes registered through `POST /api/auth/signup` receive `order_code_enabled = true` by default; pre-existing cafes remain untouched (`order_code_enabled` unchanged).
- **Dedicated `ORDER_CODE_SECRET` (Optional):** `deriveDailyOrderCode` reads `process.env.ORDER_CODE_SECRET` when set; when unset, it falls back identically to `${JWT_SECRET}:daily-order-code` so existing active daily codes do not change unexpectedly. **Note:** Setting or rotating `ORDER_CODE_SECRET` immediately changes that day's active 4-digit codes for cafes using this feature.
- **Configurable Table Rate Limit (`ORDER_RATE_LIMIT_TABLE_MAX`):** `POST /api/orders` defaults per-table order bursts to `30` per 5 minutes (matching previous behavior) and honors valid integer overrides via `ORDER_RATE_LIMIT_TABLE_MAX`.
- **Staff Visibility Without New Endpoints:** `GET /api/auth/me` includes `dailyOrderCode` when `orderCodeEnabled` is active and password/email checks are complete, allowing `OrderStatusHeader` to display today's 4-digit code to all order-viewing roles (`owner`, `manager`, `staff`).

---

## 10. Week 4 Quality — Self-Service Log Out of All Devices (Phase 4)
- **Strict Self-Only Revocation (`POST /api/auth/logout-all`):** Authenticated via `requireAuth` (including users on `mustChangePassword` or `emailVerificationRequired`) + `verifySameOrigin`. Explicitly rejects any mismatched `cafeId`/`userId` with `403`, increments `token_version` **only** for the caller's own row (`cafe_users.id = auth.user.id`, or `cafes.slug` only for an un-backfilled legacy owner), records `logout_all_devices` in `cafe_audit_logs` (no secrets), and clears the session cookie.
- **Role-Universal UI (`Sidebar.js`):** Placed "Log out of all devices" directly above "Logout" in the sidebar footer so `owner`, `manager`, and `staff` can all revoke their sessions even without access to owner-only Settings pages. Token lifetimes, cookie flags, and login flow remain unchanged.

## 11. Week 4 Phase 5 — Playwright E2E Harness via Loopback PGlite SQL Bridge

- **Local PGlite Bridge (`e2e/pglite-bridge-server.mjs`):** Rather than touching a remote database or relaxing production guards (`CAFECHASKA_TEST_SQL_BRIDGE_URL` throws if `NODE_ENV=production` or `VERCEL=1`), Playwright launches an in-memory PGlite SQL bridge bound to `127.0.0.1` alongside `next dev` with dummy `DATABASE_URL` and deterministic fixtures (`CAFE001`, active UPI, forced-password-change staff, active staff, and billing-suspended `CAFE_SUSP`).
- **Separate CI E2E Job (`.github/workflows/ci.yml`):** Kept `verify-web` (lint, typecheck, Vitest, build) blocking and added `e2e-web` as a separate job with `continue-on-error: true` so cold `next dev` / font-fetch timing variance on shared CI runners does not block merges while still running full E2E checks and uploading reports/traces.

## 12. Week 4 Phase 6 — Dependency Hygiene, SHA Pinning & Dependabot

- **No Major Upgrades (`apps/web/package.json`):** Updated only minor/patch packages within existing majors (`next` 16.5.3, `eslint-config-next` 16.5.3, `tailwindcss` / `@tailwindcss/postcss` 4.3.5, `@types/react` 19.3.4, `eslint` 9.39.5, `@playwright/test` 1.66.1) plus `npm audit fix` (without `--force`) resolving the `playwright` SSL cert verification high advisory (`GHSA-7mvr-c777-76hp`) and `semver` ReDoS moderate advisory (`GHSA-rfgr-cjwv-66j6`), bringing `npm audit` to `0` vulnerabilities. Major upgrades (`@vercel/blob` 3.x, `eslint` 10.x, `typescript` 7.x, `lucide-react` 1.x) were intentionally deferred.
- **CI Workflow Hardening (`.github/workflows/ci.yml`):** Added top-level `permissions: contents: read`, ref-scoped `concurrency` cancellation, `timeout-minutes: 15`, and pinned `actions/checkout`, `actions/setup-node`, and `actions/upload-artifact` to exact commit SHAs.
- **Dependabot (`.github/dependabot.yml`):** Enabled weekly grouped minor/patch PRs for `/apps/web` (`npm`) and `/` (`github-actions`) while ignoring major version updates.

## 13. Week 4 Phase 7 — Metadata, SEO, Manifest & Data Lifecycle

- **Metadata & Search Indexing (`layout.js`, `robots.js`, `sitemap.js`):** Configured `metadataBase`, title template, OpenGraph metadata (without broken image links), `robots.txt` disallowing `/superadmin/`, `/scan/`, `/api/`, and `/dashboard`, `sitemap.xml` listing public entry/legal routes only, and `noindex, nofollow` metadata on `/superadmin/**`, `/[cafe_slug]/**`, and `/scan/[cafe_slug]/[table_id]`. Middleware skips `/robots.txt`, `/sitemap.xml`, and `/manifest.webmanifest`.
- **Web App Manifest (`manifest.js`):** Added standalone PWA manifest pointing solely to verified existing icon asset `/globe.svg` in `public/`, with no offline service worker so QR menu freshness and auth semantics stay unchanged.
- **Lifecycle Documentation Only (`docs/DATA-LIFECYCLE.md`, `README.md`, `docs/RELEASE-CHECKLIST.md`):** Documented retention guidance (including explicit Chartered Accountant tax-retention review note), owner JSON export (`GET /api/cafe/export`), offboarding/deletion workflows, accurate `_migrations` tracking, and Week 4 pre-deploy migration `008` ordering without introducing any destructive cleanup code.
