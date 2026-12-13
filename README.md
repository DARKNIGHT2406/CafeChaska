# Cafe Chaska — QR Table Ordering & Cafe Admin Platform

Cafe Chaska is a multi-tenant QR table ordering and cafe management application built with **Next.js App Router** (`apps/web`), **Neon Postgres** (`@neondatabase/serverless`), and **Vercel Blob** (`@vercel/blob`).

## Architecture

- **Frontend & API (`apps/web`)**: Next.js 16 App Router serving both the customer QR menu (`/scan/[cafe_slug]/[table_id]`), protected cafe admin panel (`/[cafe_slug]/dashboard`, `order-management`, `menu-management`, `table-management`, `settings`), and unified `/api/*` route handlers.
- **Database**: Serverless Postgres on **Neon** (`cafes`, `categories`, `menu_items`, `cafe_tables`, `orders`).
- **Media Storage**: **Vercel Blob** for menu images and promotional videos (existing `data:` base64 media URLs remain supported for backwards compatibility).

---

## Required Environment Variables

Configure these in **Vercel Project Settings → Environment Variables** and locally in `apps/web/.env.local`:

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | **Yes** | Neon Postgres connection string (also falls back to `POSTGRES_URL`). |
| `JWT_SECRET` | **Yes** | Strong random signing secret (minimum 16 characters) for cafe admin JWT sessions. |
| `BLOB_READ_WRITE_TOKEN` | **Yes** | Vercel Blob read/write token for `/api/upload` image/video uploads. |
| `REGISTRATION_SECRET` | Optional | Server-only secret required by `POST /api/auth/register`. Leave unset to keep registration disabled. |
| `FRONTEND_URL` | Optional | Override base URL encoded into generated table QR codes (defaults to request origin). |
| `EXTERNAL_API_URL` | Optional | External API origin to proxy `/api/*` and `/uploads/*` to, if running an external backend. |

---

## Local Development

1. Install dependencies:
   ```bash
   cd apps/web
   npm install
   ```
2. Pull or create `apps/web/.env.local` with the required environment variables (`DATABASE_URL`, `JWT_SECRET`, `BLOB_READ_WRITE_TOKEN`).
3. Initialize tables and seed sample cafes (generates random per-cafe passwords in stdout):
   ```bash
   node scripts/seed-neon.mjs
   ```
4. Start the development server:
   ```bash
   npm run dev
   ```
   Open http://localhost:3000/login to sign in.

---

## Deploying to Vercel

1. Connect the GitHub repository in Vercel and set **Root Directory** to `apps/web`.
2. Connect **Neon Postgres** (`vercel integration add neon`) and **Vercel Blob** (`vercel blob create-store`).
3. Add `JWT_SECRET` (and `REGISTRATION_SECRET` if needed) in Vercel Environment Variables for Production/Preview.
4. Deploy from `main` or run `vercel --prod`.
