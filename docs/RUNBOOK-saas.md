# CafeChaska SaaS Operations Runbook (`RUNBOOK-saas.md`)

Operational guide for configuring environment variables, migrations, super-admin operators, Razorpay test mode webhooks, and rollbacks.

---

## 1. Environment Variables (`apps/web`)

| Variable | Required? | Default / Behavior if Missing | Purpose |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` | **Required** | Fails startup | Neon PostgreSQL connection string (`POSTGRES_URL` also accepted) |
| `JWT_SECRET` | **Required** | Fails closed (500/401) | HS256 secret (`>= 16` chars) for cafe owner/staff sessions & order HMAC |
| `PLATFORM_JWT_SECRET` | Required for `/superadmin` | Super-admin disabled (`503`) | Separate HS256 secret (`>= 16` chars) for platform operator cookies (`platform_token`) |
| `BLOB_READ_WRITE_TOKEN` | Required for media upload | Media uploads return `503` | Vercel Blob client upload token |
| `REGISTRATION_SECRET` | Optional | Public `/api/auth/register` blocked | Shared secret for legacy scripted cafe creation |
| `SIGNUP_ENABLED` | Optional | `'false'` (OFF) | Enables `/signup` self-serve onboarding & trial creation |
| `BILLING_ENABLED` | Optional | `'false'` (OFF) | Enables plan/trial enforcement & Settings → Plan & Billing UI |
| `TRIAL_DAYS` | Optional | `'14'` | Free trial duration in days for new self-serve cafes |
| `BILLING_GRACE_DAYS` | Optional | `'7'` | Grace period after `subscription.pending` before read-only suspension |
| `RESEND_API_KEY` | Optional | Emails logged as `skipped_unconfigured` | Resend API key for verification, forgot-password, and welcome emails |
| `MAIL_FROM` | Optional (with Resend) | Emails skipped cleanly | Verified sender address, e.g. `Cafe Chaska <no-reply@yourdomain.com>` |
| `RAZORPAY_KEY_ID` | Required when `BILLING_ENABLED=true` | Checkout returns `503` | Razorpay Key ID (`rzp_test_...` for staging/test) |
| `RAZORPAY_KEY_SECRET` | Required when `BILLING_ENABLED=true` | Checkout returns `503` | Razorpay Key Secret |
| `RAZORPAY_WEBHOOK_SECRET` | Required for webhooks | Webhook returns `401` | Razorpay webhook HMAC-SHA256 verification secret |
| `CAPTCHA_SECRET_KEY` | Optional | CAPTCHA disabled on `/signup` | Enables server-side CAPTCHA verification on `/signup`. When set, requires valid `CAPTCHA_VERIFY_URL` (fails closed if misconfigured). |
| `CAPTCHA_VERIFY_URL` | Required when `CAPTCHA_SECRET_KEY` is set | Fails closed (`503`) if `CAPTCHA_SECRET_KEY` is set without a valid HTTPS URL | Provider verification endpoint URL (e.g., Cloudflare Turnstile `siteverify`, hCaptcha, or reCAPTCHA) |
| `GEMINI_API_KEY` | Optional | AI extraction returns `503` | Google Gemini API key for menu digitization |
| `FRONTEND_URL` | Optional | Falls back to allowed request host | Canonical custom domain origin for generated table QR URLs |
| `APP_ENV_LABEL` | Required for DB CLI scripts | Unset (scripts abort cleanly) | Explicit environment safety label (`production`, `staging`, `development`) |
| `RUN_MIGRATIONS_ON_DEPLOY` | Optional | `'false'` (build skips auto-migrate) | Set `'true'` (with `VERCEL_ENV=production` & `APP_ENV_LABEL=production`) to migrate during build |
| `SENTRY_DSN` | Optional | Server/Edge Sentry disabled | Sentry DSN for unexpected 5xx server/edge errors |
| `NEXT_PUBLIC_SENTRY_DSN` | Optional | Browser Sentry disabled | Sentry public DSN for React error boundaries & client errors |
| `SENTRY_AUTH_TOKEN` | Optional | Source maps skipped during build | Enables Sentry source-map upload in Next.js build |
| `SENTRY_TRACES_SAMPLE_RATE` | Optional | `'0.05'` (`5%`) | Sampling rate (`0`–`1`) when Sentry tracing is enabled |
| `HEALTH_CHECK_TOKEN` | Optional | `/api/health/deep` returns `404` | Secret sent as `x-health-token` for deep DB + migration checks |
| `CRON_SECRET` | Optional | `/api/cron/cleanup` fails closed (`401`) | Vercel Cron Bearer secret protecting daily table cleanup |

---

## 2. Database Migration Order

Migrations live in `apps/web/migrations/` and are executed by `apps/web/scripts/migrate.mjs`:

1. `001_schema_and_indexes.sql`
2. `003_cafe_users_and_roles.sql`
3. `004_owner_contact_and_reset_tokens.sql`
4. `005_plans_subscriptions_and_onboarding.sql`
5. `005b_platform_admins.sql`
6. `006_gst_invoice_counters.sql`
7. `007_signup_and_verification_guards.sql`
8. *After orphan cleanup check only (`npm run report-orphans`):* `002_foreign_keys.sql` (`npm run migrate -- --include-fks`)

Always run `--dry-run` first and confirm target database host/database name before executing against staging or production!

---

## 3. Creating the First Platform Super-Admin

Platform administrators cannot self-register. Create one via CLI after running migrations `001 -> 006`:

```bash
cd apps/web
node scripts/create-platform-admin.mjs --email ops@yourdomain.com --name "Platform Lead"
```

- You will be prompted interactively (masked input) for a password (`>= 12` chars, `<= 72` bytes).
- The script prints the target DB host/name and requires explicit confirmation before inserting into `platform_admins`.
- Ensure `PLATFORM_JWT_SECRET` (distinct from `JWT_SECRET`) is set in Vercel before visiting `/superadmin/login`.

---

## 4. Testing Razorpay Subscriptions in Test Mode

1. Sign in to **Razorpay Dashboard → Test Mode**.
2. Create monthly subscription **Plans** in Razorpay Test Mode and copy each Plan ID (`plan_...`).
3. Update your Neon staging DB `plans` table with those Test Mode Plan IDs:
   ```sql
   UPDATE plans SET razorpay_plan_id = 'plan_test_starter_id', price_inr_monthly = 499 WHERE code = 'starter';
   UPDATE plans SET razorpay_plan_id = 'plan_test_growth_id',  price_inr_monthly = 999 WHERE code = 'growth';
   ```
4. Configure **Razorpay Webhooks** (Test Mode):
   - URL: `https://<your-staging-domain>/api/billing/webhook`
   - Secret: set exact same value in `RAZORPAY_WEBHOOK_SECRET`
   - Subscribe to events: `subscription.activated`, `subscription.charged`, `subscription.pending`, `subscription.halted`, `subscription.cancelled`, `subscription.completed`.
5. Set `SIGNUP_ENABLED=true` and `BILLING_ENABLED=true` on **Vercel Preview/Staging** only.
6. Sign up a test cafe on `/signup`, complete checkout via Razorpay Test card/UPI netbanking simulator, verify webhook activates subscription automatically (never rely solely on redirect callback), and check `billing_events` + `subscriptions`.

---

## 5. Safe Flag Rollback

Because every table/column change is additive (`IF NOT EXISTS`), you can immediately turn off new SaaS features without touching data:
1. Set `SIGNUP_ENABLED=false` and `BILLING_ENABLED=false` in Vercel Environment Variables and redeploy (or use Instant Rollback to previous deployment).
2. Existing cafes fall back cleanly to legacy/active behavior with zero login or ordering interruption.
3. For DB schema restore in an emergency, restore the Neon snapshot taken prior to running migrations.
