# Cafe Chaska — QR Table Ordering & Cafe Admin Platform

Cafe Chaska is a multi-tenant QR table ordering and cafe management application built with **Next.js 16 App Router** (`apps/web`), **Neon Postgres** (`@neondatabase/serverless`), and **Vercel Blob** (`@vercel/blob`).

## Architecture

- **Frontend & API (`apps/web`)**: Next.js 16 App Router serving the customer QR menu (`/scan/[cafe_slug]/[table_id]`), protected cafe admin panel (`/[cafe_slug]/dashboard`, `order-management`, `menu-management`, `table-management`, `settings`), and unified `/api/*` route handlers.
- **Database**: Serverless Postgres on **Neon** (`cafes`, `categories`, `menu_items`, `cafe_tables`, `orders`, `rate_limits`, audit tables, and `schema_migrations`), managed via versioned SQL migrations in `apps/web/migrations/`.
- **Media Storage**: **Vercel Blob** client uploads for menu images, videos, and cafe logos with server-side magic-byte verification (`onUploadCompleted`). Legacy `data:` base64 URLs remain supported.

---

## Required Environment Variables

Configure these in **Vercel Project Settings → Environment Variables** and locally in `apps/web/.env.local`:

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | **Yes** | Neon Postgres connection string (also falls back to `POSTGRES_URL`). |
| `JWT_SECRET` | **Yes** | Strong random signing secret (minimum 16 characters) for cafe admin JWT sessions, HMAC order retry tokens, and daily order codes. |
| `BLOB_READ_WRITE_TOKEN` | **Yes** | Vercel Blob read/write token for `/api/upload` image/video/logo uploads. |
| `GEMINI_API_KEY` | Optional | Server-only Google Gemini API key used by `POST /api/menu/ai-extract` for AI menu parsing. Never expose via `NEXT_PUBLIC_*`. |
| `REGISTRATION_SECRET` | Optional | Server-only secret required by `POST /api/auth/register` via `x-registration-secret` header (or `registrationSecret` body field). Leave unset to keep registration disabled. |
| `FRONTEND_URL` | Optional | Allowlisted base origin encoded into generated table QR codes and `Origin` checks. |
| `EXTERNAL_API_URL` | Optional | External API origin to proxy `/api/*` and `/uploads/*` to, if running an external backend. |
| `NEXT_PUBLIC_API_URL` | Optional | Client-side API base URL override (leave unset or empty for same-origin `/api/*`). |
| `NEXT_PUBLIC_BASE_URL` | Optional | Client-side frontend origin override. |

---

## Database Migrations & Safe Deploy Order

Schema DDL is **never** executed during HTTP requests (`ensureSchema()` is a no-op). Always run migrations in order before promoting a new release:

1. **Dry-run migrations first** (`apps/web`):
   ```bash
   npm run migrate -- --dry-run
   ```
2. **Apply additive baseline schema & performance indexes (`001_schema_and_indexes.sql`):**
   ```bash
   npm run migrate
   ```
3. **Check for orphan rows before enforcing Foreign Keys:**
   ```bash
   npm run report-orphans
   ```
4. **Apply Foreign Key constraints (`002_foreign_keys.sql`) ONLY after confirming zero orphans:**
   ```bash
   npm run migrate -- --include-fks
   ```
5. **Rotate any legacy default passwords** (preview first with `--dry-run`):
   ```bash
   node scripts/reset-default-passwords.mjs --dry-run
   node scripts/reset-default-passwords.mjs
   ```

---

## Local Development & Verification

1. Install dependencies:
   ```bash
   cd apps/web
   npm ci
   ```
2. Run verification checks (Vitest runs with isolated in-memory Postgres mocks; never point test runs at production `DATABASE_URL`):
   ```bash
   npm run lint
   npm run typecheck
   npm test
   npm run build
   ```
3. Start the development server against a **Neon development branch**:
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000/login` to sign in.

### Testing Vercel Blob `onUploadCompleted` Magic-Byte Checks
Vercel Blob invokes `/api/upload`'s `onUploadCompleted` webhook from Vercel's servers after a direct client upload finishes. Because Vercel cannot reach `http://localhost:3000`, test end-to-end callback verification on a **Vercel Preview Deployment** or via a temporary public HTTPS tunnel (`FRONTEND_URL`) pointing at your local server.

---

## Deploying to Vercel

1. Connect the GitHub repository in Vercel and set **Root Directory** to `apps/web`.
2. Connect **Neon Postgres** and **Vercel Blob** (`BLOB_READ_WRITE_TOKEN`).
3. Add `JWT_SECRET` (and optional `GEMINI_API_KEY` / `REGISTRATION_SECRET`) in Vercel Environment Variables.
4. Run `npm run migrate` against your target Neon branch **before** routing production traffic to the new build.
5. Deploy from `main`.
