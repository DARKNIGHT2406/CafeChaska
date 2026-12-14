# CafeChaska Security & Hardening Audit (`apps/web`)

- **Previous Audit Branch:** `audit/full-site-audit` (merged to `main`)
- **Current Hardening Branch:** `hardening/full-fix`
- **Database Safety:** Zero queries, migrations, scripts, or writes were executed against `DATABASE_URL` in `.env.local` (production Neon DB). All tests on `hardening/full-fix` ran against an isolated Vitest mock database (`tests/helpers/mockDb.js`) with dummy `DATABASE_URL` / `POSTGRES_URL` overrides.

---

## Previously Pending Items — Now Resolved on `hardening/full-fix`

1. **Zero `npm audit` Vulnerabilities (`chore(deps)`):** Removed unused `framer-motion` and added `"overrides": { "zod": "$zod" }` (`4.6.7`), reducing `npm audit --json` from **4 High** to **0 vulnerabilities** (`total: 0`). Verified `@vercel/blob/client` `handleUpload` token generation, `tsc --noEmit`, all 43 Vitest tests, and `next build` pass under the override.
2. **Versioned SQL Migrations (`001_schema_and_indexes.sql`, `002_foreign_keys.sql`):** Replaced runtime `ensureSchema()` DDL in HTTP request handlers with `scripts/migrate.mjs` (`npm run migrate`, `--dry-run`, `--include-fks`) and read-only `scripts/report-orphans.mjs` (`npm run report-orphans`).
3. **Unused Legacy Files Removed:** Deleted unused `apps/api` (including `apps/api/scripts/tables_debug.txt`), `render.yaml`, `docker-compose.yml`, and `tunnels.json` after confirming zero references in `apps/web`.
4. **Auth, CSRF, XSS, Upload, GST, Multi-Order & Realtime Hardening:**
   - Fail-closed login rate limiting (counts failed attempts only: `cafe+IP` 10/15m, IP-wide 40/15m, progressive delay across IPs, uniform `401` + dummy bcrypt compare) and slug regex on `/api/auth/register`.
   - `verifySameOrigin` rejects missing `Origin` + `Referer` (`403`) across every state-changing authenticated API route (including `auth/logout`, `categories`, `menu-items`, `tables`, `cafe/*`, and `upload` token requests).
   - Magic-byte verification + auto-`del()` mismatch cleanup in `onUploadCompleted` (`src/lib/uploadMagicBytes.ts`), plus raster-only media URL validation blocking `data:image/svg+xml` and `http://` (`isSafeMenuMediaUrl`), plus strict CSP in `next.config.mjs`.
   - Sold-out enforcement on `POST /api/orders`, DB-backed order idempotency + HMAC retry tokens, 30-minute late-UTR grace cutoff enforced in SQL `WHERE`, optional IST daily 4-digit counter order code, GST-inclusive tax breakdown + `PrintableBillModal`, multi-order `localStorage` tracking + counter status polling, shared `CafeContext` SSE stream (4.5s server poll + overlap lookback + `visibilitychange` pause), SQL-level KPI aggregation without `LIMIT 5000`, gradual TypeScript in `src/lib`, modularized pages (`< 300` lines each), and `0` ESLint errors / `0` warnings (`eslint --max-warnings=0`).

---

## What Could Not Be Tested Locally

1. **Real Neon Postgres Execution:** Live SQL execution of `001_schema_and_indexes.sql`, `report-orphans.mjs`, `002_foreign_keys.sql`, `reset-default-passwords.mjs`, `dashboard` SQL aggregate queries, and real Neon `TIMESTAMPTZ` SSE cursors remain **UNTESTED** to avoid touching the production `.env.local` database.
2. **Live Vercel Blob `onUploadCompleted` Webhook & `del()`:** Signature checks were verified with unit tests and `handleUpload` token generation ran with a dummy token, while live Vercel-hosted callback delivery requires a Preview Deployment or public HTTPS tunnel.
3. **Live Browser E2E on `hardening/full-fix`:** Earlier commits had Playwright/browser verification against a local server, whereas the new changes on `hardening/full-fix` (GST settings/printable bill, multi-order switcher UI, modularized page splits) were verified via Vitest, `tsc --noEmit`, `eslint --max-warnings=0`, and `next build` without starting a server against `.env.local`.
4. **`next/image` `unoptimized` Visual Check & Next.js `middleware` -> `proxy` Deprecation:** Build emits Next 16's deprecation notice for `src/middleware.js` (kept intentionally compatible with existing config).
