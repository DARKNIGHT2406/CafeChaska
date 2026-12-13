# CafeChaska Full-Site Audit Report (`apps/web`)

- **Branch:** `audit/full-site-audit` (branched from `main` at `9c669d0`)
- **Database Safety:** Zero queries or writes were executed against the production Neon database or live Vercel deployment. All runtime and browser checks were run locally against an isolated in-memory mock Postgres store (`http://localhost:3000` / `http://127.0.0.1:3100`).
- **Final Verification Snapshot (after commit `45fc215`):**
  - `npm run lint`: **0 errors** (6 pre-existing `<img>` optimization warnings; 0 `jsx-a11y/alt-text` warnings).
  - `npm run build`: **Passed** (`Next.js 16.5.1 (Turbopack)`, compiled in `5.2s`, `16/16` static/dynamic routes generated; 1 Next 16 deprecation notice for `middleware` -> `proxy`).
  - `npm audit --json`: **0 Critical, 0 Moderate, 0 Low, 4 High** (reduced from 20 total / 2 Critical / 14 High; remaining 4 High are in `@vercel/blob` -> `@vercel/oidc` -> `@vercel/cli-config` -> `zod` where `npm audit fix --force` proposes a breaking downgrade to `@vercel/blob@2.4.0`).
  - **Automated API/Security/QR Suite (`verify-security-and-qr.cjs`):** `PASS 1` through `PASS 10` **all passed**.
  - **Local Browser E2E Retest (`http://localhost:3000`, desktop `1280x800` & mobile `375x812` / `390x844`):** Passed across Login, Dashboard, Menu Management, Table Management, Customer QR Scan & Cart/Ordering, Order Management (SSE + status flow), Settings (Cafe Name + Password validation), Logout, and SSR page titles.

---

## Resolution Summary (All Fixed Issues)

| ID | Severity | Issue Summary | Commit | Status |
| --- | --- | --- | --- | --- |
| **C1** | Critical | Upgrade `next` & `eslint-config-next` to `16.5.1` (`0` criticals left) and fix React 19 hook lint rules | `155c338` | **Fixed & Verified** |
| **H1** | High | Verify HMAC-SHA256 JWT signature + expiry + slug using Edge Web Crypto API in `src/middleware.js` | `552940a` | **Fixed & Verified** |
| **H2** | High | Move session JWT to `HttpOnly; SameSite=Lax` cookie (`Secure` on HTTPS), add `POST /api/auth/logout`, remove `document.cookie` JWT writes | `08aabef` | **Fixed & Verified** |
| **H3** | High | Add rate limiting (`429 Retry-After`) on login, register, password change, upload, and `POST /api/orders` (`src/lib/rateLimit.js`) | `f5ef589` | **Fixed & Verified** |
| **H4** | High | Add `?summary=pendingCount` lightweight query for `Sidebar.js` and bound order/dashboard/menu queries (`LIMIT`) | `d5d9e30` | **Fixed & Verified** |
| **H5** | High | Emit SSE `id:` cursor on initial `connected` frame (`stream/route.js`) and decouple `range` via `rangeRef` in `dashboard/page.js` | `70f532b` | **Fixed & Verified** |
| **M1** | Medium | Validate `file.size` before buffering and check JPEG/PNG/GIF/WebP/MP4/WebM magic bytes in `upload/route.js` | `7fc6288` | **Fixed & Verified** |
| **M2** | Medium | Add length/array/URL scheme validation on `menu-items` APIs, `min="0" step="0.01"` & category switcher in `ItemModal`, remove dead `upload_preset` | `968e3ad` | **Fixed & Verified** |
| **M3** | Medium | Round order/UI currency totals to 2 decimals, enforce order status transition rules, add `idempotencyKey` retry deduplication | `5c295d8` | **Fixed & Verified** |
| **M4** | Medium | Handle `/api/categories` & `/api/menu-items` errors in `/scan`, replace broken `"Error"` `placehold.co` boxes with inline SVG/icon fallback, remove hardcoded veg badge, add `"All"` filter pill | `335e222` | **Fixed & Verified** |
| **M5** | Medium | Remove duplicate mobile drawer close button, fix resize `<main>` squeeze, wrap category chips, keep touch category edit/delete controls visible | `b76b1ee` | **Fixed & Verified** |
| **M6** | Medium | Add `alt` text on all images, `htmlFor`/`id` labels, icon `aria-label`s, `aria-pressed`/`tablist` semantics, replace literal `"Trash"` text with `Trash2` icon | `1fa094e` | **Fixed & Verified** |
| **M7** | Medium | Restrict `images.remotePatterns` and add security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`) in `next.config.mjs` | `e57c0f2` | **Fixed & Verified** |
| **M8** | Medium | Sync `Sidebar` pending badge via API fetch on SSE events and replace blocking `alert()` dialogs with inline error banners | `14e2503` | **Fixed & Verified** |
| **L1** | Low | Replace truncated backend diagnostic text and dead `href="#"` link on `/login` | `ce17cdd` | **Fixed & Verified** |
| **L2** | Low | Fix singular/plural copy, sidebar `Order Management` truncation, cafe display names in subtitles, SSR/client route `<title>` metadata (`layout.js` templates), and `aria-hidden` on occluded mobile header toggle | `ab53baa`, `45fc215` | **Fixed & Verified** |
| **L3** | Low | Add inline password validation hints and high-contrast `Update Password` submit button in Settings | `60d133e` | **Fixed & Verified** |
| **L4** | Low | Replace `framer-motion` with CSS transitions in `MenuItemCard.js` and `MenuManager.js` to slim QR/menu client bundles *(DB `ensureSchema()` left untouched pending approval)* | `2c17020` | **Partially Fixed** |
| **L5** | Low | Document `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_BASE_URL`, registration header usage, lint/build commands, and legacy files in `README.md` | `418c64a` | **Fixed & Verified** |

---

## Original Audit Findings Reference (Confirmed at Audit Time)

### Critical Issues
- **C1 (`apps/web/package.json:13,18`, `package-lock.json`):** `npm audit --json` reported 20 vulnerabilities (2 Critical, 14 High, 3 Moderate, 1 Low) including `next@16.1.6` advisories, `cross-spawn`, and `@vercel/blob` chain. **Fixed in `155c338`.**

### High Issues
- **H1 (`apps/web/src/middleware.js:48-66`):** Decoded JWT payload via `atob` without verifying HMAC signature. **Fixed in `552940a`.**
- **H2 (`apps/web/src/app/login/page.js:55`, `cafeAuth.js`, `auth/login`, `auth/register`):** Stored JWT in non-`HttpOnly` client cookie without `SameSite`/`Secure`. **Fixed in `08aabef`.**
- **H3 (`api/auth/login`, `api/auth/register`, `api/cafe/password`, `api/orders`):** Missing rate limiting. **Fixed in `f5ef589`.**
- **H4 (`Sidebar.js:27-88`, `api/orders/[cafeId]`, `api/dashboard/[cafeId]`, `api/menu-items/[id]`):** Polled full order history every 15s and ran unbounded queries. **Fixed in `d5d9e30`.**
- **H5 (`api/orders/[cafeId]/stream/route.js:67`, `dashboard/page.js:99-130`):** Initial SSE frame missed `id:`, and Dashboard restarted SSE whenever date filters changed. **Fixed in `70f532b`.**

### Medium Issues
- **M1 (`api/upload/route.js:36-55`):** Trusted spoofable `file.type` header and buffered before size checks. **Fixed in `7fc6288`.**
- **M2 (`api/menu-items`, `api/menu-items/[id]`, `ItemModal.js:55,102,131-138`):** Unbounded fields / unvalidated media URLs, missing `min`/`step`, locked edit category, dead `upload_preset`. **Fixed in `968e3ad`.**
- **M3 (`api/orders/route.js`, `order-management/page.js:393`, `scan/page.js:85,262`):** Float rounding, missing status transition guard, and missing order `idempotencyKey`. **Fixed in `5c295d8`.**
- **M4 (`scan/page.js`, `MenuItemCard.js`, `MenuManager.js`):** Silent error swallow, broken `placehold.co` `"Error"` boxes, hardcoded veg dot, missing `"All"` category pill. **Fixed in `335e222`.**
- **M5 (`Sidebar.js`, `[cafe_slug]/layout.js`, `MenuManager.js`):** Duplicate mobile close buttons, resize width squeeze, hover-only category controls. **Fixed in `b76b1ee`.**
- **M6 (`ItemModal.js`, `table-management`, `MenuItemCard.js`, `scan`, `dashboard`, `order-management`):** Missing `alt`, missing `htmlFor`/`id`, missing `aria-label`s, literal `"Trash"` button. **Fixed in `1fa094e`.**
- **M7 (`apps/web/next.config.mjs`):** Broad `**` `remotePatterns` and missing security headers. **Fixed in `e57c0f2`.**
- **M8 (`MenuManager.js`, `Sidebar.js`, `table-management`, `order-management`):** Stale closures, SSE count drift, blocking `alert()` calls. **Fixed in `14e2503`.**

### Low Issues
- **L1 (`login/page.js:20,79-82,127`):** Truncated diagnostic status and dead `href="#"` link. **Fixed in `ce17cdd`.**
- **L2 (`dashboard`, `order-management`, `Sidebar`, `scan`, `CafeContext`, sub-route `layout.js`):** Pluralization, sidebar truncation, cafe display names, SSR/dynamic titles. **Fixed in `ab53baa` & `45fc215`.**
- **L3 (`settings/page.js:32-36,285-314`):** Missing password hints & low contrast submit button. **Fixed in `60d133e`.**
- **L4 (`MenuItemCard.js`, `MenuManager.js`, `lib/db.js:13-94`):** `framer-motion` bundle weight **fixed in `2c17020`**; `ensureSchema()` cold-start DDL remains **pending approval**.
- **L5 (`README.md`):** Missing `NEXT_PUBLIC_*` env vars and setup/legacy notes. **Fixed in `418c64a`.**

---

## What Is Pending (Requires Your Approval)

1. **`@vercel/blob` Upstream `zod` Advisory (4 High):** `npm audit` flags `@vercel/blob` -> `@vercel/oidc` -> `@vercel/cli-config` -> `zod <4.6.6`. Auto-fix requires `--force` downgrade to `@vercel/blob@2.4.0` (breaking change), so it was left as-is pending Vercel's upstream `@vercel/blob` patch release.
2. **Database Schema & Cold-Start DDL (`L4` — `src/lib/db.js:13-94`):** Moving `ensureSchema()` out of request handlers into a standalone migration runner (and optionally adding a persistent `idempotency_key` column/unique index on `orders`) touches DB schema/migration behavior, so it was deferred pending your approval.
3. **Unused Legacy Files & `middleware.js` Rename:** `apps/api`, `render.yaml`, `docker-compose.yml`, and `tunnels.json` remain untouched (awaiting approval to delete). `src/middleware.js` was kept rather than deleting/renaming to `src/proxy.js` without approval (`next build` handles it with a deprecation warning).

---

## What Could Not Be Tested

1. **Real Neon Postgres Execution:** Live Postgres SQL queries, composite `(updated_at, id)` SSE reconnect timing against real Neon `TIMESTAMPTZ` microsecond precision, and `Asia/Kolkata` bucketing on live DB rows were not tested in order to avoid touching the production Neon database.
2. **Live Vercel Blob Uploads (`put()`):** Auth, pre-buffer size limits, and binary magic-byte rejection were verified locally; actual upload egress to Vercel Blob storage with a live `BLOB_READ_WRITE_TOKEN` was not executed.
3. **HTTPS `Secure` Flag & Direct `document.cookie` Inspection in Browser:** The automated Node HTTP test confirmed `Set-Cookie: HttpOnly; SameSite=Lax` on `/api/auth/login` and `Max-Age=0` on `/api/auth/logout`, and browser E2E confirmed authenticated flows & logout redirects worked via cookies, while `document.cookie` itself could not be executed via `page.evaluate` inside the browser subagent harness and `Secure` requires HTTPS (local tests ran over `http://localhost:3000`).

---

## Manual Actions Required in Vercel or Neon

1. **Vercel Deployment & Env Vars (when you decide to deploy this branch):**
   - Review/merge `audit/full-site-audit` into `main` (nothing was pushed to `main` or deployed to production during this audit).
   - Confirm `JWT_SECRET` (16+ chars) and `BLOB_READ_WRITE_TOKEN` remain configured in Vercel Project Settings for `production` and `preview` (already created earlier during project setup; note `JWT_SECRET` is now also checked in Edge middleware `src/middleware.js`).
   - Optionally attach a Redis integration (e.g., Upstash Redis) if you want distributed cross-instance rate limiting (`H3`) and order idempotency (`M3`) across Vercel serverless instances.
2. **Neon Database:**
   - Create a separate **Neon staging/development branch** for pre-production integration testing so future DB checks never risk production data.
   - Verify no seeded cafes still use predictable/default passwords and rotate cafe admin passwords via **Settings → Change Password** if needed.
