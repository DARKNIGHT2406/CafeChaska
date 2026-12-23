# CafeChaska Performance, Caching & Region Alignment Guide

All figures below clearly separate **Measured** local/codebase observations from **Estimated** production Neon/Vercel projections.

---

## 1. Vercel & Neon Region Alignment

- **Vercel Function Region:** `apps/web/vercel.json` pins serverless functions to **`bom1` (Mumbai, India)** because CafeChaska primarily serves Indian cafes and QR table diners.
- **Neon Database Region Requirement:** Your Neon Postgres project should be hosted in **`aws-ap-south-1` (Mumbai)** so serverless DB round-trips stay within the same metro (~2–8 ms) instead of crossing oceans (~120–250 ms per query).
  - If `aws-ap-south-1` is unavailable on your Neon plan, place Neon in **`aws-ap-southeast-1` (Singapore)** and switch `apps/web/vercel.json` `"regions"` to `["sin1"]` so compute and DB stay co-located.
- **How to Check Current Neon Region:**
  1. Open **Neon Console → Project → Settings → General** (or **Dashboard → Project Overview**).
  2. Read the **Region** field (for example `AWS US East (N. Virginia)` vs `AWS Asia Pacific (Mumbai)` / `Singapore`).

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

## 3. Public Menu Caching (`MENU_CACHE_SECONDS`)

- **Customer Reads (`GET /api/categories/[id]`, `GET /api/menu-items/[id]`):**
  - Active cafes emit `Cache-Control: public, s-maxage=30, stale-while-revalidate=60` by default (override with `MENU_CACHE_SECONDS`; `0` disables caching and emits `no-store`).
  - Suspended/unverified cafes, empty results, and error responses (`4xx`/`5xx`) always return `Cache-Control: no-store`.
- **Fresh Admin Reads:** `MenuManager` appends `?fresh=1` + `x-cafe-fresh: 1` + auth credentials so admin/staff requests always receive `Cache-Control: private, no-store` via a separate URL cache key. Owners see price edits and Sold Out toggles immediately; customer QR scans pick them up within `<= 30s`.
- **Table & Order Endpoints Never Cached:** `GET /api/tables/[id]/[tableId]` carries dynamic `upiId`, `upiPayeeName`, and daily `orderCodeRequired` state, so it always returns `Cache-Control: no-store`. Order and payment routes remain uncached.

---

## 4. Live Orders (SSE) Database Optimization (`008_orders_stream_index.sql`)

1. **Removed `SELECT *`:** The stream selects only the 22 columns required by `mapOrder(...)` + cursor fields (`updated_at_raw`, `update_delta_ms`), excluding `payment_token_hash` and `idempotency_key`.
2. **Two-Step Poll Query:** Each tick first runs a lightweight check:
   ```sql
   SELECT id, updated_at::text AS updated_at_raw
   FROM orders
   WHERE cafe_id = $1
     AND updated_at >= ($2::timestamptz - (5 * INTERVAL '1 second'))
   ORDER BY updated_at ASC, id ASC
   ```
   Full-row columns (`items` JSONB, `gst_breakdown`, etc.) are fetched **only** when one or more `(id, updated_at_raw)` entries differ from `emittedVersions`.
3. **Tailored Index (`008`):** `idx_orders_cafe_updated_id_asc ON orders (cafe_id, updated_at ASC, id ASC)` aligns directly with the `WHERE` filter and `ORDER BY` tie-breaking clause so idle ticks can be served via index/index-only scans without reading JSONB payloads.

---

## 5. Measured vs Estimated SSE Performance

### Measured (Local Harness: `scripts/load-test-sse.mjs` + PGlite)
Executed locally against a PGlite-backed `127.0.0.1` HTTP SSE server (`10` concurrent clients, `3.03s` window, `500ms` synthetic benchmark poll interval to capture multiple idle ticks quickly):
- **SSE Clients / Errors:** `10` connected (`10` `connected` events, `10` `new-order` events, `40` `: ping` heartbeats), **`0` errors**
- **Throughput:** `19.83` SSE messages/sec
- **Connect Latency:** `p50 = 41 ms`, `p95 = 50 ms`
- **PGlite Two-Phase Poll Queries:** `50` lightweight `(id, updated_at_raw)` checks vs `10` full-row fetches (**`80%` of idle poll cycles skipped full-row JSONB reads**); poll query execution **`avg = 1.77 ms`**, **`p95 = 2.68 ms`**.

### Estimated (Production Neon + Vercel Runtime)
Production code polls every `SSE_POLL_INTERVAL_MS = 4500` ms (`4.5s`) inside a `45s` stream lifecycle, paused when the browser tab is hidden (`CafeContext`):
- **Estimated steady query load per continuously visible admin tab:** ~`13.3` lightweight checks/min (~`800` checks/hr), plus full-row fetches **only** when new orders or status changes occur.
- **Estimated multi-cafe concurrency:**
  - `20` concurrent visible tabs: ~`4.4` lightweight queries/sec (~`267` queries/min).
  - `100` concurrent visible tabs: ~`22.2` lightweight queries/sec (~`1,333` queries/min).
  - **Idle bandwidth/TOAST savings:** During non-peak minutes when no order changes within the 5-second lookback window, full `items` JSONB reads drop by ~`90–95%` (estimated) compared to `SELECT *`.

---

## 6. When to Move From SSE DB Polling to a Push Service

Keep the current indexed two-phase SSE stream until any of these triggers are hit:
1. **Concurrent visible admin tabs consistently exceed ~`100`** (`> 20` lightweight Neon queries/sec baseline across idle cafes), OR
2. **Neon active compute hours / connection concurrency** approaches your plan threshold due to always-on SSE polling, OR
3. **Sub-second delivery (`< 500ms`)** becomes a product requirement (current average delivery latency is half of `4.5s` ≈ `2.25s`).

At that point, publish order IDs from `POST /api/orders`, `claim-payment`, and `PATCH /status` to an external pub/sub channel (such as **Upstash Redis Pub/Sub**, **Ably**, or **Pusher**) and query Neon only upon event wakeup.

---

## 7. HSTS Rollout & When to Raise `Strict-Transport-Security`

- `apps/web/next.config.mjs` currently sets `Strict-Transport-Security: max-age=15552000` (`180` days) without `includeSubDomains` or `preload`.
- **When to raise it:** Keep `max-age=15552000` while custom domains, subdomains, or staging hosts are still being provisioned. Only increase `max-age` to `31536000`–`63072000` (1–2 years) and add `includeSubDomains` after verifying valid TLS/HTTPS across **every** apex and subdomain on your primary domain so browsers never get locked out of a non-HTTPS subdomain.
