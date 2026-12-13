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
| `JWT_SECRET` | **Yes** | Strong random signing secret (minimum 16 characters) for cafe admin JWT sessions and Edge middleware verification. |
| `BLOB_READ_WRITE_TOKEN` | **Yes** | Vercel Blob read/write token for `/api/upload` image/video uploads. |
| `REGISTRATION_SECRET` | Optional | Server-only secret required by `POST /api/auth/register` via `x-registration-secret` header (or `registrationSecret` body field). Leave unset to keep registration disabled. |
| `FRONTEND_URL` | Optional | Override base URL encoded into generated table QR codes (defaults to request origin, using `http://` for local/LAN hosts and `https://` otherwise). |
| `EXTERNAL_API_URL` | Optional | External API origin to proxy `/api/*` and `/uploads/*` to, if running an external backend. |
| `NEXT_PUBLIC_API_URL` | Optional | Client-side API base URL override (leave unset or empty for same-origin `/api/*`). |
| `NEXT_PUBLIC_BASE_URL` | Optional | Client-side frontend origin override. |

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

5. Verify lint and production build:
   ```bash
   npm run lint
   npm run build
   ```

## Legacy Files Note

The repository still retains legacy Express/Render/Docker files (`apps/api`, `render.yaml`, `docker-compose.yml`, `tunnels.json`) that are not used by the live `apps/web` Vercel + Neon deployment.

---

## Deploying to Vercel

1. Connect the GitHub repository in Vercel and set **Root Directory** to `apps/web`.
2. Connect **Neon Postgres** (`vercel integration add neon`) and **Vercel Blob** (`vercel blob create-store`).
3. Add `JWT_SECRET` (and `REGISTRATION_SECRET` if needed) in Vercel Environment Variables for Production/Preview.
4. Deploy from `main` or run `vercel --prod`.
