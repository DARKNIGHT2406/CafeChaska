# CafeChaska Performance Guide — Caching, SSE Load & Scaling

All figures below clearly separate **Measured** local test-harness numbers from **Estimated** production Neon/Vercel projections.

---

## 1. Public Menu Caching (`MENU_CACHE_SECONDS`)

- **Customer Reads (`GET /api/categories/[id]`, `GET /api/menu-items/[id]`):**
  - Active cafes emit `Cache-Control: public, s-maxage=30, stale-while-revalidate=60` by default (override with `MENU_CACHE_SECONDS`; `0` disables caching and emits `no-store`).
  - Suspended/unverified cafes, empty results, and error responses (`4xx`/`5xx`) always return `Cache-Control: no-store`.
- **Fresh Admin Reads:** `MenuManager` appends `?fresh=1` + `x-cafe-fresh: 1` + auth credentials so admin/staff requests always receive `Cache-Control: private, no-store` via a separate URL cache key. Owners see price edits and Sold Out toggles immediately; customer QR scans pick them up within `<= 30s`.
- **Table & Order Endpoints Never Cached:** `GET /api/tables/[id]/[tableId]` carries dynamic `upiId`, `upiPayeeName`, and daily `orderCodeRequired` state, so it always returns `Cache-Control: no-store`. Order and payment routes remain uncached.

---

## 2. Live Orders (SSE) Database Optimization (`008_orders_stream_index.sql`)

1. **Removed `SELECT *`:** The stream now selects only the 22 columns required by `mapOrder(...)` + cursor fields (`updated_at_raw`, `update_delta_ms`), excluding `payment_token_hash` and `idempotency_key`.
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

## 3. Measured vs Estimated SSE Performance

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

## 4. When to Move From SSE DB Polling to a Push Service

Keep the current indexed two-phase SSE stream until any of these triggers are hit:
1. **Concurrent visible admin tabs consistently exceed ~`100`** (`> 20` lightweight Neon queries/sec baseline across idle cafes), OR
2. **Neon active compute hours / connection concurrency** approaches your plan threshold due to always-on SSE polling, OR
3. **Sub-second delivery (`< 500ms`)** becomes a product requirement (current average delivery latency is half of `4.5s` ≈ `2.25s`).

At that point, publish order IDs from `POST /api/orders`, `claim-payment`, and `PATCH /status` to an external pub/sub channel (such as **Upstash Redis Pub/Sub**, **Ably**, or **Pusher**) and query Neon only upon event wakeup.
