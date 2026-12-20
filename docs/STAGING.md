# CafeChaska Staging Environment Guide

Operational guide for running an isolated Neon + Vercel staging environment without ever mixing preview traffic or test data into production.

---

## 1. Create a Neon Staging Branch

1. Open **Neon Console → CafeChaska Project → Branches**.
2. Create a new branch named `staging` (either **from Production data snapshot** to mirror realistic catalogs cleanly, or **Schema-only** for a blank database).
3. Copy the pooled connection string (`DATABASE_URL`) for the `staging` branch — never reuse the production branch URL.
4. Apply eligible schema migrations from `apps/web` with `APP_ENV_LABEL=staging`:
   ```bash
   cd apps/web
   APP_ENV_LABEL=staging npm run migrate -- --dry-run
   APP_ENV_LABEL=staging npm run migrate -- --confirm-host=<staging-neon-host>
   ```
5. Optionally seed 2 demo cafes (`STAGE001`, `STAGE002`) with randomized non-slug passwords (printed once):
   ```bash
   APP_ENV_LABEL=staging node scripts/seed-staging.mjs --confirm-host=<staging-neon-host>
   ```
   > **Safety Guard:** `seed-staging.mjs` and `seed-neon.mjs` refuse to execute when `APP_ENV_LABEL=production` or `VERCEL_ENV=production`.

---

## 2. Vercel Environment Variable Scoping (`Preview` vs `Production`)

| Variable | Preview / Staging Scope | Production Scope |
| :--- | :--- | :--- |
| `APP_ENV_LABEL` | `staging` | `production` |
| `DATABASE_URL` / `POSTGRES_URL` | **Neon `staging` branch URL ONLY** | **Neon `production` branch URL** |
| `JWT_SECRET` / `PLATFORM_JWT_SECRET` | Dedicated staging secrets | Dedicated production secrets |
| `RAZORPAY_KEY_ID` / `KEY_SECRET` / `WEBHOOK_SECRET` | Razorpay **Test Mode** (`rzp_test_...`) | Razorpay Live keys (when enabled) |
| `RESEND_API_KEY` / `MAIL_FROM` | Staging/sandbox sender | Verified production sender |
| `RUN_MIGRATIONS_ON_DEPLOY` | `false` (never auto-runs on Preview) | `false` default (`true` only when deliberate) |
| `SIGNUP_ENABLED` / `BILLING_ENABLED` | Test `true` on staging first | Keep `false` until go-live sign-off |

- **Preview Traffic Safety:** Every GitHub PR / feature branch (`feat/**`, `fix/**`) builds under Vercel `Preview` (`VERCEL_ENV=preview`) and connects exclusively to Neon `staging`. `deploy-migrate.mjs` refuses to run outside `VERCEL_ENV=production`.

---

## 3. Staging Go-Live Checklist Before Production Promotion

1. Run `APP_ENV_LABEL=staging npm run migrate` on Neon `staging` and confirm `GET /api/health/deep` returns `200` (`status: "ok"`).
2. Test customer QR scan (`/scan/STAGE001/<tableId>`), Counter & UPI orders, UTR claim, and Admin approval (`STAGE001`).
3. If `SIGNUP_ENABLED=true` / `BILLING_ENABLED=true` are enabled on staging, complete a full Razorpay Test Mode checkout and confirm `billing_events` + `subscriptions` transition via webhook.
4. Verify Sentry captures an intentional test exception (if testing error monitoring) with zero PII, headers, cookies, or tokens attached.
5. Verify `/login`, `/privacy`, `/terms`, `/refund-policy`, `/contact`, and `401`/`403` guards before promoting to `main`.
