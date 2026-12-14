# CafeChaska Production Deploy Guide (Hinglish)

Is guide ko strictly step-by-step follow karein taaki live customer orders, payments, ya production Neon database mein kabhi data loss na ho.

---

## Zaroori Rule: Vercel Preview Hamesha Dev Database Use Kare!
- **Branch push karne se PEHLE**, Vercel Dashboard -> Project Settings -> Environment Variables mein jaakar confirm karein ki **Preview** environment (`DATABASE_URL` / `POSTGRES_URL`) kisi **Neon Dev / Staging branch** par set hai — **Production DB URL par kabhi nahi**.
- Production DB URL sirf **Production** environment mein hona chahiye. Agar Preview par production DB lag gaya toh PR preview server real production data par chalne lagega.

---

## Step 1: Database Backup Pehle Banao (Mandatory)
1. Neon Console mein apna Production branch open karein.
2. Naya **Snapshot / Backup Branch** create karein (e.g. `backup-before-hardening-YYYY-MM-DD`).
3. Confirm karein ki aapke local shell ya CI mein `.env.local` sirf tab load ho jab aap intentionally production target host verify kar chuke hon.

---

## Step 2: Legacy Default Passwords Reset Karo
Agar kisi cafe ka password abhi bhi uske `cafe_id` (slug) ke barabar hai, toh naya code deploy karne se pehle unhe random passwords se reset karein:

```bash
cd apps/web
node scripts/reset-default-passwords.mjs --dry-run
node scripts/reset-default-passwords.mjs
```
- Script chalte hi terminal par **Target database host** aur **database name** print hoga aur confirmation mangega (`YES` ya exact host type karein, ya CI/non-interactive run ke liye `--confirm-host=<host>` pass karein).
- Har cafe ka naya password SQL UPDATE se **pehle** console par print hota hai — in passwords ko securely store karein aur cafe owners ko share karein.

---

## Step 3: Migration 001 Run Karo (Additive Schema + Performance Indexes)
`001_schema_and_indexes.sql` sirf safe additive columns/indexes add karta hai aur `orders.table_id` ko nullable banata hai (`ALTER TABLE ... DROP NOT NULL`), bina purana data ya login tode:

```bash
cd apps/web
npm run migrate -- --dry-run
npm run migrate
```
- Target DB host confirm karne ke baad hi migration chalegi.
- Confirm output mein `Applied 001_schema_and_indexes.sql.` dikhe.

---

## Step 4: App Deploy Karo (`main` Branch Merge)
1. GitHub PR (`hardening/full-fix` -> `main`) review karke merge karein.
2. Vercel Environment Variables check karein (`Production`):
   - `DATABASE_URL` (Production Neon URL)
   - `JWT_SECRET` (minimum 16 characters, strong random secret)
   - `BLOB_READ_WRITE_TOKEN` (Vercel Blob store)
   - `FRONTEND_URL` (optional — agar custom domain use kar rahe hain toh `https://yourdomain.com`)
   - `GEMINI_API_KEY` (optional — sirf AI menu upload ke liye)
   - `REGISTRATION_SECRET` (optional — public registration band rakhne ke liye ya secret-gate karne ke liye)
3. Vercel Production deployment **Ready** hone ka wait karein.

---

## Step 5: Live Production Smoke Test
Production URL open karke quick verify karein (mobile ~375px aur desktop dono par):
1. **Login:** Galat password par `"Invalid Cafe ID or password"` (`401`), sahi password par dashboard open ho.
2. **Menu & Sold Out:** Ek item ko `Sold out` mark karke QR `/scan/...` par check karein ki customer usse add na kar sake.
3. **QR Ordering + GST Bill:** Counter order place karke `View / Print Bill` check karein (GST settings enable ho toh CGST/SGST dikhe).
4. **UPI Order + Approval:** Online UPI QR, timer, 12-digit UTR claim aur admin **Order Management -> Payment received** verify karein.
5. **Settings & Logout:** Display name/logo update aur **Change Password** test karein, fir Logout redirect check karein.

---

## Step 6: Foreign Keys Sirf Baad Mein Lagao (`002_foreign_keys.sql`)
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
1. **App Rollback (Instant):** Vercel Dashboard -> Deployments -> pichhle stable production deployment par **Instant Rollback** click karein (ya GitHub par merge commit revert karein).
2. **Foreign Keys Rollback (Sirf agar `002` apply ho gaya ho aur issue de):**
   ```sql
   ALTER TABLE orders DROP CONSTRAINT IF EXISTS fk_orders_table;
   ALTER TABLE orders DROP CONSTRAINT IF EXISTS fk_orders_cafe;
   ALTER TABLE cafe_tables DROP CONSTRAINT IF EXISTS fk_cafe_tables_cafe;
   ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS fk_menu_items_category;
   ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS fk_menu_items_cafe;
   ALTER TABLE categories DROP CONSTRAINT IF EXISTS fk_categories_cafe;
   ```
3. **Database Full Rollback:** Agar emergency data restore zaroori ho toh Step 1 mein banaye gaye Neon **Backup Branch** ko primary restore/promote karein.
