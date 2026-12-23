# CafeChaska Production Deploy Guide (Hinglish)

Is guide ko strictly step-by-step follow karein taaki live customer orders, payments, ya production Neon database mein kabhi data loss na ho.

---

## Zaroori Rule: Vercel Preview Hamesha Dev Database Use Kare!
- **Branch push karne se PEHLE**, Vercel Dashboard -> Project Settings -> Environment Variables mein jaakar confirm karein ki **Preview** environment (`DATABASE_URL` / `POSTGRES_URL`) kisi **Neon Dev / Staging branch** par set hai — **Production DB URL par kabhi nahi**.
- Production DB URL sirf **Production** environment mein hona chahiye. Agar Preview par production DB lag gaya toh PR preview server real production data par chalne lagega.

---

## Feature Flag Defaults (Zero Disruption Guarantee)
- `SIGNUP_ENABLED` default **OFF** (`false`) hai.
- `BILLING_ENABLED` default **OFF** (`false`) hai.
- In flags ko off rakh kar deploy karne par saare existing cafes bina kisi interruption, lock-out, ya extra login step ke pehle jaise hi kaam karte rahenge. Flags ko sirf staging test pass hone ke baad ek-ek karke enable karein.

---

## Step 1: Database Backup Pehle Banao (Mandatory)
1. Neon Console mein apna Production branch open karein.
2. Naya **Snapshot / Backup Branch** create karein (e.g. `backup-before-saas-YYYY-MM-DD`).
3. Confirm karein ki aapke local shell ya CI mein `.env.local` sirf tab load ho jab aap intentionally target host verify kar chuke hon.

---

## Step 2: Legacy Default Passwords Reset Karo
Agar kisi cafe ka password abhi bhi uske `cafe_id` (slug) ke barabar hai, toh deploy se pehle unhe random passwords se reset karein:

```bash
cd apps/web
APP_ENV_LABEL=production node scripts/reset-default-passwords.mjs --dry-run
APP_ENV_LABEL=production node scripts/reset-default-passwords.mjs
```
- Script chalte hi terminal par **Target database host** aur **database name** print hoga aur confirmation mangega (`YES` ya exact host type karein, ya CI/non-interactive run ke liye `--confirm-host=<host>` pass karein).
- Har cafe ka naya password SQL UPDATE se **pehle** console par print hota hai — in passwords ko securely store karein aur cafe owners ko share karein.

---

## Step 3: Migrations 001 + 003 -> 004 -> 005 -> 005b -> 006 -> 007 Run Karo (Additive Only)
Ye saari migrations purely additive aur idempotent (`IF NOT EXISTS`) hain aur purane logins, tables, ya orders ko nahi todti:
1. `001_schema_and_indexes.sql`
2. `003_cafe_users_and_roles.sql` (`cafe_users` banata hai aur existing cafe owners ko username `'owner'` ke saath backfill karta hai)
3. `004_owner_contact_and_reset_tokens.sql` (`email_verified_at`, `password_reset_tokens`, `email_outbox`)
4. `005_plans_subscriptions_and_onboarding.sql` (`plans`, `subscriptions` backfill with `'legacy'` active plan, `billing_events`, `tos_acceptances`)
5. `005b_platform_admins.sql` (`platform_admins`, `platform_audit_logs`)
6. `006_gst_invoice_counters.sql` (`gst_invoice_counters` aur `orders.gst_invoice_number`)
7. `007_signup_and_verification_guards.sql` (`email_verification_required`, `phone_normalized`, aur `trial_claims` deduplication)

Pehle Neon Staging branch par test karein, fir Production par:

```bash
cd apps/web
APP_ENV_LABEL=production npm run migrate -- --dry-run
APP_ENV_LABEL=production npm run migrate
```
- Target DB host confirm karne ke baad hi migration chalegi.
- Confirm output mein confirm karein ki `003` -> `004` -> `005` -> `005b` -> `006` -> `007` cleanly apply ho gayi hain.

---

## Step 4: Platform Super-Admin Create Karein (Optional / Recommended)
Migrations lagne ke baad pehla platform operator CLI se banayein (password print nahi hoga):

```bash
cd apps/web
node scripts/create-platform-admin.mjs --email ops@yourdomain.com --name "Platform Lead"
```

---

## Step 5: App Deploy Karo (`main` Branch Merge)
1. GitHub PR (`feat/saas-foundation` -> `main`) review karke merge karein.
2. Vercel Environment Variables check karein (`Production`):
   - **Existing Required:** `DATABASE_URL`, `JWT_SECRET` (`>= 16` chars), `BLOB_READ_WRITE_TOKEN`, `FRONTEND_URL` (optional), `GEMINI_API_KEY` (optional), `REGISTRATION_SECRET` (optional)
   - **New SaaS Variables:**
     - `PLATFORM_JWT_SECRET` (alag strong random secret `>= 16` chars — `JWT_SECRET` se different)
     - `SIGNUP_ENABLED=false` (pehle OFF rakhein, testing ke baad `'true'` karein)
     - `BILLING_ENABLED=false` (pehle OFF rakhein, Razorpay setup ke baad `'true'` karein)
     - `RESEND_API_KEY`, `MAIL_FROM` (owner verification & password reset emails ke liye)
     - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (jab billing enable karein)
     - `TRIAL_DAYS=14`, `BILLING_GRACE_DAYS=7`, optional `CAPTCHA_SECRET_KEY` + `CAPTCHA_VERIFY_URL`
   - **Week 3 Production Readiness Variables (Optional / Safe Defaults):**
     - `APP_ENV_LABEL=production` (default: unset; CLI scripts require explicit label matching `VERCEL_ENV`)
     - `RUN_MIGRATIONS_ON_DEPLOY=false` (default: `'false'`; sirf deliberate deploy auto-migration ke liye `'true'` karein)
     - `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN` (default: unset; Sentry monitoring disabled)
     - `SENTRY_AUTH_TOKEN` (default: unset; source-map upload disabled)
     - `SENTRY_TRACES_SAMPLE_RATE=0.05` (default: `0.05`)
     - `HEALTH_CHECK_TOKEN` (default: unset; `/api/health/deep` returns `404`)
     - `CRON_SECRET` (default: unset; `/api/cron/cleanup` returns `401`)
3. Vercel Production deployment **Ready** hone ka wait karein.

---

## Step 6: Live Production Smoke Test
1. **Existing Login & QR Menu:** Purane Cafe ID + password se login, dashboard, sold out toggle, QR ordering, aur GST/non-GST bill verify karein (flags OFF par 100% unchanged).
2. **RBAC & Team:** Settings -> Team mein ek staff/manager create karke forced change-password aur restricted routes verify karein.
3. **Owner Email & Reset:** Settings mein owner email 6-digit OTP verify karein aur Forgot Password flow test karein.
4. **Super-Admin & Legal:** `/superadmin/login` aur `/privacy`, `/terms`, `/refund-policy`, `/contact` check karein.
5. **Gradual Flag Activation (Staging pehle):** Razorpay test mode + legal placeholder + lawyer/CA review ke baad hi `SIGNUP_ENABLED` aur `BILLING_ENABLED` ko `'true'` karein.

---

## Step 7: Foreign Keys Sirf Baad Mein Lagao (`002_foreign_keys.sql`)
Naya code smoothly chalne ke baad hi orphan rows check karein aur Foreign Keys (`002_foreign_keys.sql`) lagayein:

```bash
cd apps/web
npm run report-orphans
```
- Agar `report-orphans` **0 orphan rows** bataye, tab run karein:
  ```bash
  npm run migrate -- --include-fks
  ```
- Agar `orders_with_deleted_table_id > 0` dikhe (purane deleted tables ke orders), toh pehle unka `table_id` safely `NULL` karein (`table_number` safe rahega) aur fir `--include-fks` chalayein:
  ```sql
  UPDATE orders o
  SET table_id = NULL
  WHERE o.table_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM cafe_tables t WHERE t.id = o.table_id);
  ```

---

## Rollback Steps (Agar Koi Issue Aaye)
1. **Feature Flag Instant Off:** `SIGNUP_ENABLED=false` aur `BILLING_ENABLED=false` set karein (bina DB touch kiye turant legacy behavior restore hoga).
2. **App Rollback (Instant):** Vercel Dashboard -> Deployments -> pichhle stable production deployment par **Instant Rollback** click karein (ya GitHub par merge commit revert karein).
3. **Foreign Keys Rollback (Sirf agar `002` apply ho gaya ho aur issue de):**
   ```sql
   ALTER TABLE orders DROP CONSTRAINT IF EXISTS fk_orders_table;
   ALTER TABLE orders DROP CONSTRAINT IF EXISTS fk_orders_cafe;
   ALTER TABLE cafe_tables DROP CONSTRAINT IF EXISTS fk_cafe_tables_cafe;
   ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS fk_menu_items_category;
   ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS fk_menu_items_cafe;
   ALTER TABLE categories DROP CONSTRAINT IF EXISTS fk_categories_cafe;
   ```
4. **Database Full Rollback:** Agar emergency data restore zaroori ho toh Step 1 mein banaye gaye Neon **Backup Branch** ko primary restore/promote karein.
