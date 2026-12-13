# CafeChaska Full-Site Audit Report (`apps/web`)

- **Branch:** `audit/full-site-audit` (branched from `main` at `9c669d0`)
- **Database Safety:** Zero queries or writes were executed against the production Neon database or live Vercel deployment. All runtime and browser checks were run locally against `http://localhost:3000` backed by an isolated in-memory mock Postgres store.
- **Build & Tooling Snapshot (at audit time):**
  - `npm run lint`: 0 errors, 4 warnings (`<img>` / missing `alt` in `table-management/page.js:159`, `ItemModal.js:173`, `ItemModal.js:188`).
  - `npm run build`: Compiled and passed (`Next.js 16.1.6`), with deprecation warning: `The "middleware" file convention is deprecated. Please use "proxy" instead.`
  - `npm audit --json`: **20 vulnerabilities** (**2 Critical**, **14 High**, **3 Moderate**, **1 Low**).

---

## Critical Issues

### C1. Vulnerable Dependencies in `apps/web` (`next@16.1.6`, `cross-spawn`, `@vercel/blob` chain)
- **Location:** `apps/web/package.json:13,18`, `apps/web/package-lock.json`
- **Confirmed Evidence:** `npm audit --json` reported 20 vulnerabilities (2 Critical, 14 High, 3 Moderate, 1 Low):
  - `next` (`16.1.6`, direct dependency): flagged **Critical** for unauthenticated RCE on Windows-hosted servers, RCE in Image Optimization API (AVIF/SVG) and `use cache`, Middleware/Proxy bypasses, SSRF in rewrites/Image Optimization, and Server Actions DoS (fix available in `next@16.5.1`).
  - `cross-spawn` (transitive): **Critical** Windows command/argument injection.
  - `@vercel/blob` (`^2.9.0`, direct dependency): **High** via `@vercel/oidc` -> `@vercel/cli-config` -> `zod` DoS.
  - Transitive **High** advisories in `sharp`, `postcss`, `brace-expansion`, `minimatch`, `picomatch`, `js-yaml`, `flatted`, `browserslist`, `nanoid`, `source-map-js`.
- **Impact:** Critical RCE/SSRF/middleware bypass exposure in Next.js runtime and build/image pipelines.
- **Proposed Fix:** Upgrade `next` and `eslint-config-next` to the latest patched 16.x release (`16.5.1+`), update `@vercel/blob` / transitive lockfile dependencies where compatible, run `npm audit` again, and verify `npm run lint` + `npm run build`.

---

## High Issues

### H1. Middleware Verifies JWT Payload Without Checking Signature (`atob` Only)
- **Location:** `apps/web/src/middleware.js:48-66`
- **Confirmed Evidence:** Middleware splits `token.value` on `.` and decodes the payload with `atob(normalized)` to check `payload.cafe.slug === routeSlug` and `payload.exp`, without verifying the HMAC signature (`JWT_SECRET`). (API routes still verify signatures via `requireCafeAdmin`, and `[cafe_slug]/layout.js:13` verifies via `verifyJwtToken`, but middleware allows unauthenticated visitors carrying a forged unsigned token payload directly into admin page routes.)
- **Impact:** Attackers can craft a fake JWT cookie (`header.{"cafe":{"slug":"CAFE001"}}.sig`) to bypass Next.js route-level auth redirects and render admin page HTML/bundles.
- **Proposed Fix:** Verify the JWT HMAC-SHA256 signature using Web Crypto API (`crypto.subtle`) against `JWT_SECRET` in Edge middleware (migrating `src/middleware.js` to Next 16 `src/proxy.js` or fixing in place cleanly) and fail closed to `/login` when invalid or `JWT_SECRET` is unset.

### H2. Auth JWT Stored in Non-`HttpOnly` Client Cookie Without `SameSite`/`Secure` Flags
- **Location:** `apps/web/src/app/login/page.js:55`, `apps/web/src/lib/cafeAuth.js:3-46`, `apps/web/src/app/api/auth/login/route.js:34-43`, `apps/web/src/app/api/auth/register/route.js:61-65`
- **Confirmed Evidence:** `login/page.js:55` writes `document.cookie = \`token=${data.token}; path=/; max-age=86400\`` client-side without `HttpOnly`, `SameSite=Lax`, or `Secure`. `cafeAuth.js:45` clears it via `document.cookie` and reads it in JS for `Authorization: Bearer ...` headers.
- **Impact:** Any XSS or malicious browser extension/script can exfiltrate the full 24-hour admin JWT via `document.cookie`; missing `SameSite`/`Secure` weakens cookie transport and CSRF defenses.
- **Proposed Fix:** Set `token` as an `HttpOnly; SameSite=Lax; Path=/` cookie (`Secure` in production) directly on the `Set-Cookie` response from `POST /api/auth/login` and `POST /api/auth/register`, add `POST /api/auth/logout` to clear it server-side, rely on `credentials: 'include'` (which `serverAuth.js` already checks via `cookies`), and avoid returning/reading raw JWTs in `document.cookie`.

### H3. No Rate Limiting on Authentication, Password Change, or Public Order Submission
- **Location:** `apps/web/src/app/api/auth/login/route.js:8-47`, `apps/web/src/app/api/auth/register/route.js:27-69`, `apps/web/src/app/api/cafe/password/route.js:11-64`, `apps/web/src/app/api/orders/route.js:11-102`
- **Confirmed Evidence:** None of the auth endpoints or public `POST /api/orders` have request throttling or brute-force lockouts.
- **Impact:** Attackers can brute-force cafe passwords via `/api/auth/login`, hammer `bcrypt` comparisons (CPU DoS), or flood the kitchen with fake QR orders via `POST /api/orders`.
- **Proposed Fix:** Add a shared server-side rate-limiter helper (e.g., sliding-window per IP + target `cafeId`/`tableId`, returning `429 Too Many Requests` with `Retry-After`) across login, register, password change, upload, and public order creation.

### H4. `Sidebar.js` Polls Entire Order History Every 15s & Unbounded Queries in `orders` / `dashboard`
- **Location:** `apps/web/src/components/Sidebar.js:27-62,88`, `apps/web/src/app/api/orders/[cafeId]/route.js:15-18`, `apps/web/src/app/api/dashboard/[cafeId]/route.js:160-169`, `apps/web/src/app/api/menu-items/[id]/route.js:16-26`
- **Confirmed Evidence:**
  - `Sidebar.js:30,50,88` calls `GET /api/orders/${cafeSlug}` on mount and every 15s across **every** admin page (Dashboard, Menu, Tables, Settings, Order Management) solely to filter `.filter(o => o.status === 'pending').length`.
  - `GET /api/orders/[cafeId]` (`orders/[cafeId]/route.js:16`) runs `SELECT * FROM orders WHERE cafe_id = ... ORDER BY created_at DESC` with **no `LIMIT`**, returning every historical order and full `items` JSONB.
  - `GET /api/dashboard/[cafeId]` (`dashboard/[cafeId]/route.js:160-162`) pulls all matching `orders` rows (`SELECT *`) into Node memory (for `30d`/`all` this could be thousands of rows).
- **Impact:** Severe latency, serverless memory growth, and redundant Postgres/egress bandwidth on every admin tab every 15 seconds as a cafe's order history grows.
- **Proposed Fix:** Add a lightweight count mode (`?summary=pendingCount` or `GET /api/orders/[cafeId]?countsOnly=true` running `SELECT COUNT(*)::int`) for `Sidebar.js`; add bounded pagination / `LIMIT` (and active-first filtering) on `GET /api/orders/[cafeId]`; and aggregate dashboard totals/hourly/daily buckets directly in Postgres SQL (or select only required columns).

### H5. SSE Stream Misses Idle-Reconnect Cursor & Restarts on Every Dashboard Filter Change
- **Location:** `apps/web/src/app/api/orders/[cafeId]/stream/route.js:67-97`, `apps/web/src/app/[cafe_slug]/dashboard/page.js:99-130`
- **Confirmed Evidence:**
  - In `stream/route.js:67`, the initial `connected` event does **not** include an SSE `id:` line (`send(\`event: connected\\ndata: ...\`)`). Only when an order actually changes (line 91) is `id: ${eventId}` emitted. Because the stream intentionally exits after 45 seconds (line 70) on Vercel serverless, an idle stream reconnects with **no `Last-Event-ID`**, resets `cursorTs = NOW()`, and can miss orders created during the exit + reconnect gap until the 15s fallback poll.
  - Confirmed in Browser Audit (Step 2): `dashboard/page.js:130` includes `range` in the SSE `useEffect` dependency array (`[cafe_slug, range, fetchDashboard]`), causing the EventSource connection (`/api/orders/CAFE001/stream`) to abort (`net::ERR_ABORTED`) and reconnect every time the user switches between `Today`, `Last 7 Days`, `30 Days`, and `All Time`.
- **Impact:** Potential missed real-time order alerts on idle SSE reconnects, plus unnecessary server SSE churn whenever changing dashboard date filters.
- **Proposed Fix:** Emit `id: ${cursorTs}|${cursorId}\n` on the `connected` SSE frame (and periodic sync cursor if needed), and decouple `range` (via a `rangeRef`) from the SSE setup `useEffect` in `dashboard/page.js`.

---

## Medium Issues

### M1. Upload Route Trusts Spoofable `file.type` Header & Buffers Before Checking Size
- **Location:** `apps/web/src/app/api/upload/route.js:36-55`
- **Confirmed Evidence:** `upload/route.js:36` checks only `file.type` (`multipart/form-data` MIME header sent by the client), and `upload/route.js:48` calls `Buffer.from(await file.arrayBuffer())` before validating `buffer.length > maxSize` (line 52).
- **Impact:** A client can upload an HTML/SVG or arbitrary binary disguised with `Content-Type: image/png` to public Vercel Blob storage, or force server memory allocation with oversized files before `file.size` is checked.
- **Proposed Fix:** Check `file.size` before buffering, and verify binary magic bytes (JPEG `FF D8 FF`, PNG `89 50 4E 47`, GIF `47 49 46 38`, WebP `RIFF....WEBP`, MP4 `ftyp`, WebM `1A 45 DF A3`) before calling `put()`.

### M2. Missing URL Scheme & Input Length Validation on Menu Items + Stale Upload Field
- **Location:** `apps/web/src/app/api/menu-items/route.js:15-55`, `apps/web/src/app/api/menu-items/[id]/route.js:69-91`, `apps/web/src/components/ItemModal.js:55,131-138`
- **Confirmed Evidence:**
  - `POST` and `PUT /api/menu-items` accept arbitrary-length `name`, `description`, `ingredients`, `images`, and unvalidated `imageUrl` / `videoUrl` / `images[]` strings without verifying safe URL schemes (`https://`, `http://`, or `data:image/` for legacy).
  - `ItemModal.js:131-138` lacks `min="0"` and `step="0.01"` on the price input, and `ItemModal.js:55` still sends leftover `upload_preset: 'cafe_chaska_unsigned'`.
  - Editing an item in `ItemModal.js:102` locks `categoryId` to the active tab, making it impossible to move an item to another category even though `DELETE /api/categories/[id]` (`categories/[id]/route.js:83`) instructs users to `"Delete or move its items first."`
- **Impact:** Oversized payloads or malformed media URLs can be stored; admins cannot move items between categories.
- **Proposed Fix:** Enforce length/array bounds and URL scheme validation in `menu-items` APIs, add `min="0" step="0.01"` and a category selector in `ItemModal`, and remove the dead `upload_preset` field.

### M3. Order Pricing & Line-Item Totals Lack Monetary Rounding + Missing Order Idempotency
- **Location:** `apps/web/src/app/api/orders/route.js:64-66,89`, `apps/web/src/app/[cafe_slug]/order-management/page.js:393`, `apps/web/src/app/scan/[cafe_slug]/[table_id]/page.js:85,262`
- **Confirmed Evidence:** `computedTotal += authoritativePrice * quantity` (`orders/route.js:65`) and UI line totals use unrounded IEEE-754 float arithmetic (e.g., `49.99 * 3 === 149.97000000000003`), and `POST /api/orders` has no duplicate/idempotency guard against rapid retries on flaky mobile networks.
- **Impact:** Decimal prices can produce floating-point display artifacts (`.000000000003`) in orders and dashboard totals; network retries can submit duplicate kitchen tickets.
- **Proposed Fix:** Round currency calculations to 2 decimal places (`Math.round(val * 100) / 100`), enforce order status transition rules in `PATCH /api/orders/[cafeId]/[orderId]/status`, and support a client-generated `idempotencyKey` (or short-window duplicate guard / submission lock).

### M4. Customer QR Page Silently Drops Menu/Category Errors, Hardcodes Veg Badge, and Shows Broken `"Error"` Placeholder
- **Location:** `apps/web/src/app/scan/[cafe_slug]/[table_id]/page.js:30-56,174`, `apps/web/src/components/MenuItemCard.js:15,56,72-77`, `apps/web/src/components/MenuManager.js:417,446,462-467`
- **Confirmed Evidence (Code + Browser Audit Steps 3 & 5):**
  - `scan/[cafe_slug]/[table_id]/page.js:36-50` only checks `tableRes.ok`; if `catRes` or `itemRes` fails (`500`), it silently sets `items([])` and displays `"No delicious items found here."`
  - `MenuItemCard.js:15,56` and `MenuManager.js:417,446` fall back to external `https://placehold.co/400?text=Error`, which was observed in Browser Audit Steps 3 & 5 literally rendering `"Error"` on broken/empty items (`Masala Chai`) instead of an inline SVG/icon placeholder.
  - `MenuItemCard.js:73` and `MenuManager.js:463` hardcode `item.isVeg !== false` even though no `is_veg` field exists in DB (`db.js:41-53`) or `ItemModal.js`.
  - No `"All"` category pill exists in `scan` (`page.js:190-203`) despite `filteredItems` checking `activeCategory === 'all'` on line 174.
- **Impact:** Customers see misleading green veg dots on all dishes, broken `"Error"` images, and silent empty states on API failure.
- **Proposed Fix:** Check `catRes.ok` and `itemRes.ok` with an explicit error/retry UI on `/scan`, replace `placehold.co` with a clean local inline SVG/icon placeholder, remove the misleading hardcoded veg indicator (unless backed by real data), and add an `"All"` category option.

### M5. Mobile Sidebar Resize Layout Overlap & Duplicate Close Buttons
- **Location:** `apps/web/src/components/Sidebar.js:122-153`, `apps/web/src/app/[cafe_slug]/layout.js:37-42`
- **Confirmed Evidence (Browser Audit Step 3 at `375x812`):**
  - When `isMobileMenuOpen` is true, both the fixed mobile top bar (`Sidebar.js:123-128`) and the mobile sidebar header (`Sidebar.js:150-153`) render duplicate `✖️` close buttons at `z-50`.
  - Resizing across desktop/mobile breakpoints left the sidebar pushing `<main>` horizontally, squeezing content to `104px` width where `"EDIT"` overlapped `"Masala Chai"` and caused horizontal overflow.
  - Category controls in `MenuManager.js:317,325` (`✎` / `×`) use `opacity-0 group-hover:opacity-100`, hiding them on touchscreens and keyboard navigation.
- **Impact:** Broken mobile UX when resizing or tapping category edit/delete on phones/tablets.
- **Proposed Fix:** Remove the duplicate mobile close button, keep mobile `<aside>` out of flow (`fixed` only, ensuring `<main>` never squeezes), add `md:opacity-0 md:group-hover:opacity-100 opacity-100` (plus `group-focus-within:opacity-100`) for category action buttons, and add horizontal scroll padding/wrap improvements on mobile category tabs.

### M6. Accessibility Gaps Across Forms, Modals, Buttons, & Images
- **Location:** `apps/web/src/components/ItemModal.js:119-162,188`, `apps/web/src/app/[cafe_slug]/table-management/page.js:127-133,173-177`, `apps/web/src/components/MenuItemCard.js:44,100-102,150-158`, `apps/web/src/components/MenuManager.js:315-329,438`, `apps/web/src/app/scan/[cafe_slug]/[table_id]/page.js:253,265-295`, `apps/web/src/components/Sidebar.js:125,152`
- **Confirmed Evidence (Browser Audit Steps 3–5 + `eslint`):**
  - Missing `alt` attributes on `MenuItemCard.js:44,153`, `ManagerItemCard` (`MenuManager.js:438`), and `ItemModal.js:188`.
  - Form `<label>` elements lack `htmlFor`/`id` in `ItemModal.js` and `table-management/page.js:127`; customer cart inputs (`scan` page lines 270, 282, 289) have no `<label>`.
  - Icon-only buttons (`Sidebar` toggle/close, `MenuItemCard` `+`/`-`/lightbox close, `scan` cart `+`/`-`/close, `MenuManager` `✎`/`×`) lack `aria-label`; `table-management` delete button renders literal text `"Trash"` instead of a proper icon/accessible label.
- **Impact:** Screen readers and keyboard users cannot reliably identify images, inputs, or icon actions.
- **Proposed Fix:** Add `alt` text on all images, wire `htmlFor`/`id` (or `aria-label`) on every input, add `aria-label` to all icon-only buttons, and replace literal `"Trash"` text with a `Trash2` icon + `aria-label="Delete table ..."`.

### M7. Overly Permissive Remote Image Patterns & Missing Security Headers in `next.config.mjs`
- **Location:** `apps/web/next.config.mjs:1-40`
- **Confirmed Evidence:** `images.remotePatterns` permits `{ protocol: 'https', hostname: '**' }` and `{ protocol: 'http', hostname: '**' }`, and no `headers()` function configures `X-Content-Type-Options`, `X-Frame-Options`, or `Referrer-Policy`.
- **Impact:** Broadens exposure to unvalidated remote image hosts and clickjacking on admin pages.
- **Proposed Fix:** Add standard security response headers (`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`) and scope `remotePatterns` to HTTPS / Vercel Blob hosts.

### M8. `MenuManager` State Stale Closure & Native `alert()`/`confirm()` + Dashboard/Sidebar Sync Issues
- **Location:** `apps/web/src/components/MenuManager.js:115,117,124,129,233`, `apps/web/src/components/Sidebar.js:78-80`, `apps/web/src/app/[cafe_slug]/order-management/page.js:205`
- **Confirmed Evidence:** `MenuManager` uses `setItems(items.map(...))` / `setItems([...items, savedItem])` instead of functional updaters; `Sidebar.js:79` increments `pendingCount` on SSE `new-order` independently of `loadCount`, which can temporarily drift if an order arrives while the initial count fetch is in flight; Settings/Menu/Tables/Orders rely on blocking `alert()` / `confirm()`.
- **Impact:** Possible stale state during quick saves, slight temporary badge count drift on non-Order-Management pages, and blocking native browser dialogs.
- **Proposed Fix:** Switch to functional `setItems((prev) => ...)` in `MenuManager`, fetch accurate pending counts on SSE updates in `Sidebar` (or deduplicate by ID), and replace blocking `alert()` calls with inline dismissible error/status alerts.

---

## Low Issues

### L1. Login Diagnostic Truncation & Dead `"Contact Support"` Link
- **Location:** `apps/web/src/app/login/page.js:20,79-82,127`
- **Confirmed Evidence (Browser Audit Step 1):** `setHealth(\`Online: ${text.substring(0, 20)}\`)` cuts off `"Cafe Chaska API is running..."` mid-word as `"Online: Cafe Chaska API is r"`, exposes internal API/network diagnostics on the public login screen, and `"Contact Support"` (`href="#"`) is a dead link.
- **Proposed Fix:** Replace raw text truncation with a clean `"Online"` / `"Offline"` indicator without exposing debug details, and update or remove the dead `href="#"` link.

### L2. Pluralization, Truncation, & Dynamic Browser `<title>` Polish
- **Location:** `apps/web/src/app/[cafe_slug]/dashboard/page.js:183,257,398,416`, `apps/web/src/app/[cafe_slug]/order-management/page.js:239`, `apps/web/src/components/Sidebar.js:175,180`, `apps/web/src/app/scan/[cafe_slug]/[table_id]/page.js:88,231`, `apps/web/src/context/CafeContext.js:49`
- **Confirmed Evidence (Browser Audit Steps 2, 3, 5, 6):**
  - `"1 Menu Items"` (`dashboard/page.js:257`) and `"1 Items • Table T1"` (`scan/page.js:231`) do not handle singular `1`.
  - Sidebar `"Order Management"` truncates to `"Order Manage..."` when badge `1` is visible (`Sidebar.js:175`), and badge `aria-label` says `"1 pending orders"` (`Sidebar.js:180`).
  - Dashboard (`dashboard/page.js:183,398`) and Order Management (`order-management/page.js:239`) headers display `cafe_slug` (`CAFE001`) instead of `cafe.name`.
  - Admin `<title>` stays `"<Cafe> | Dashboard"` on all subpages (`CafeContext.js:49`); customer `/scan` `<title>` stays `"Cafe Chaska"` instead of `displayCafeName`.
- **Proposed Fix:** Fix singular/plural text, give sidebar `Order Management` enough space (slightly smaller horizontal padding/text), show `cafe.name` in Dashboard/Order Management subtitles, and set route-specific `document.title` values.

### L3. Settings Change Password Contrast & Missing Validation Hints
- **Location:** `apps/web/src/app/[cafe_slug]/settings/page.js:32-36,285-314`
- **Confirmed Evidence (Browser Audit Step 7):** `"Update Password"` remains disabled silently without telling the user whether the password is `< 8` characters or confirmation doesn't match, and enabled styling looks too close to the disabled button state.
- **Proposed Fix:** Add concise inline validation messages below the password fields and strengthen enabled vs disabled button contrast.

### L4. `framer-motion` Bundle Weight on Customer QR Menu & `ensureSchema()` Cold-Start DDL
- **Location:** `apps/web/src/components/MenuItemCard.js:4`, `apps/web/src/components/MenuManager.js:4`, `apps/web/src/lib/db.js:13-94`
- **Confirmed Evidence:** `framer-motion` is bundled for the customer mobile QR menu solely for simple opacity/height transitions (`MenuItemCard.js`), and `ensureSchema()` executes sequential `CREATE TABLE/INDEX IF NOT EXISTS` statements on every cold serverless invocation.
- **Proposed Fix:** Consider CSS transitions instead of `framer-motion` on customer `/scan` (keeping `apps/web` bundle leaner), and move schema DDL behind an explicit setup/migration script once DB migrations are formalized. *(Schema changes / file deletions will not be performed without approval.)*

### L5. `README.md` Missing Client Env Vars & Legacy File Status
- **Location:** `README.md:17-25`, `apps/web/src/config.js:3-4`
- **Confirmed Evidence:** `config.js` reads `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_BASE_URL`, which are absent from `README.md`. `README.md` also doesn't note the `x-registration-secret` header requirement for `/api/auth/register` or the `apps/api` / `render.yaml` / `docker-compose.yml` / `tunnels.json` legacy files.
- **Proposed Fix:** Document `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_BASE_URL`, registration header usage, and `npm run lint` / `npm run build` commands in `README.md`.

---

## Summary Count
- **Critical:** 1 (`C1`)
- **High:** 5 (`H1` – `H5`)
- **Medium:** 8 (`M1` – `M8`)
- **Low:** 5 (`L1` – `L5`)

**Waiting for your approval before starting STEP 2 (fixing in severity order, one commit per issue) or deleting/changing any schema or legacy files.**
