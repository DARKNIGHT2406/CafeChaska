# CafeChaska Performance & Region Alignment Guide

This document explains compute/database region pairing, measured SSE stream query behavior, estimated database load, and future scaling recommendations (documented for planning — not yet implemented).

---

## 1. Vercel & Neon Region Alignment

- **Vercel Function Region:** `apps/web/vercel.json` pins serverless functions to **`bom1` (Mumbai, India)** because CafeChaska primarily serves Indian cafes and QR table diners.
- **Neon Database Region Requirement:** Your Neon Postgres project should be hosted in **`aws-ap-south-1` (Mumbai)** so serverless DB round-trips stay within the same metro (~2–8 ms) instead of crossing oceans (~120–250 ms per query).
  - If `aws-ap-south-1` is unavailable on your Neon plan, place Neon in **`aws-ap-southeast-1` (Singapore)** and switch `apps/web/vercel.json` `"regions"` to `["sin1"]` so compute and DB stay co-located.
- **How to Check Current Neon Region:**
  1. Open **Neon Console → Project → Settings → General** (or **Dashboard → Project Overview**).
  2. Read the **Region** field (for example `AWS US East (N. Virginia)` vs `AWS Asia Pacific (Mumbai)` / `Singapore`).
  3. Notice your current `.env.local` pooler host can also show the AWS region in the subdomain (e.g. `us-east-1.aws.neon.tech`). If production Neon is still in US East (`us-east-1`), plan a low-traffic migration to Mumbai (`ap-south-1`) or Singapore (`ap-southeast-1`) using Neon restore/dump so cold/hot queries avoid cross-continent latency.
  - Builds never fail when Vercel and Neon are in different regions; co-location is a runtime latency optimization.

---

## 2. Function Duration Limits (`maxDuration`)

Explicit `export const maxDuration` limits are configured on long-running routes:

| Route | Configured `maxDuration` | Reason |
| :--- | :--- | :--- |
| `/api/orders/[cafeId]/stream` | `60` seconds | Accommodates the `45s` (`45000ms`) SSE polling loop plus startup/cleanup cleanly. |
| `/api/menu/ai-extract` | `60` seconds | Gemini multimodal parsing of up to 5 images or a 10-page PDF. |
| `/api/menu/bulk-import` | `30` seconds | Single-transaction batch insert of up to 150 menu items & categories. |
| `/api/upload` | `30` seconds | Vercel Blob client upload handshake + magic-byte inspection. |

> **Action Required:** Verify `maxDuration` compatibility against your active Vercel plan (Hobby w/ Fluid Compute supports up to 300s; Hobby without Fluid Compute caps at 10s–60s; Pro supports up to 300s–800s).

---

## 3. SSE Stream Database Poll Behavior (Measured vs Estimated)

### Measured in Codebase
From `apps/web/src/app/api/orders/[cafeId]/stream/route.js` and `apps/web/src/lib/sseCursor.ts`:
- **Connection window:** `45000` ms (`45` seconds) per HTTP SSE request before clean stream close & client reconnect.
- **DB poll interval:** `SSE_POLL_INTERVAL_MS = 4500` ms (`4.5` seconds) inside each visible tab (`1` SQL query per tick on `orders` filtered by `cafe_id` + `updated_at` with `SSE_OVERLAP_LOOKBACK_SECONDS = 5`).
- **Tab visibility gating:** `CafeContext` opens one shared `EventSource` per visible browser tab and closes/pauses polling when `document.hidden === true`.

### Estimated Query Load (Assuming Continuous Visible Tabs)
- **Queries per active visible admin tab:**
  - `45s / 4.5s ≈ 10` poll queries per stream window (+ `1` `SELECT NOW()` if initial cursor unset, plus `1` auth `token_version` lookup on reconnect).
  - **Estimated steady rate:** ~**`13–15` SQL queries/minute** per continuously visible admin tab (~`800–900` queries/hour per active screen).
- **Estimated Scaling Example:**
  - `10` active cafes (1 visible tab each): ~`130–150` queries/min (`~2.5` queries/sec).
  - `50` concurrent visible tabs: ~`650–750` queries/min (`~11–12.5` queries/sec).
  - Because `idx_orders_cafe_updated` indexes `(cafe_id, updated_at DESC)`, each query is an index range scan; however, constant polling keeps Neon compute active whenever admin screens stay open.

---

## 4. Future Scaling Recommendations (Not Yet Implemented)

1. **Public QR Menu Caching (`GET /api/menu-items/[cafeId]`, `GET /api/categories/[cafeId]`):**
   - Currently these dynamic endpoints hit Neon Postgres on every customer QR scan (`no-store`/uncached).
   - Recommendation: Move public read responses to edge/data caching with **`Cache-Control: public, s-maxage=30, stale-while-revalidate=300`** or Next.js `unstable_cache` / cache tags (`menu-${cafeId}`, `categories-${cafeId}`) invalidated via `revalidateTag(...)` whenever a cafe creates, edits, deletes, toggles sold-out, or bulk-imports items/categories.
   - Keep `GET /api/orders*` and `GET /api/tables/[id]/[tableId]` uncached (`no-store`) or carefully revalidated because order status and daily order codes change dynamically.

2. **Push Pub/Sub Service to Replace SSE DB Polling:**
   - If concurrent active cafe admin tabs exceed ~`100` (where continuous `4.5s` DB polling drives significant Neon compute hours), decouple kitchen notifications from Postgres polling using **Upstash Redis Pub/Sub (or Vercel Queues / Ably / Pusher)**:
     - On `POST /api/orders`, `claim-payment`, and `PATCH /status`, publish `{ orderId, updatedAt }` to channel `cafe-orders:${cafeId}`.
     - Admin clients subscribe via push (or long-poll wakeups), querying Neon Postgres **only when an actual order event arrives**, cutting idle DB queries by **>95%**.

---

## 5. HSTS Rollout & When to Raise `Strict-Transport-Security`

- `apps/web/next.config.mjs` currently sets `Strict-Transport-Security: max-age=15552000` (`180` days) without `includeSubDomains` or `preload`.
- **When to raise it:** Keep `max-age=15552000` while custom domains, subdomains, or staging hosts are still being provisioned. Only increase `max-age` to `31536000`–`63072000` (1–2 years) and add `includeSubDomains` after verifying valid TLS/HTTPS across **every** apex and subdomain on your primary domain so browsers never get locked out of a non-HTTPS subdomain.
