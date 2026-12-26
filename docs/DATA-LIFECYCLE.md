# Data Lifecycle, Retention, Export & Deletion Procedure

> **Policy Note:** CafeChaska does **not** automatically delete or purge business records (orders, UPI/counter payment claims, invoices, audit logs, billing events, subscriptions, or user accounts) in code or scheduled jobs today. All lifecycle retention or offboarding actions require explicit human review.

---

## 1. Data Categories & Retention Baseline

| Category | Storage | Recommended Minimum Retention | Notes |
| --- | --- | --- | --- |
| **Orders, Order Items & GST Invoices** (`orders`, `gst_invoice_counters`) | Neon Postgres | **8 financial years** (advisory) | GST rules and income-tax assessments typically mandate multi-year invoice preservation. **Have a Chartered Accountant (CA) or qualified tax advisor review and approve any retention period or deletion policy before shortening retention for tax/GST records.** |
| **Payment Verification & Audit Logs** (`payment_audit_logs`, `billing_events`, `platform_audit_logs`) | Neon Postgres | Same as Orders / Subscriptions | Required for UPI UTR disputes, Razorpay webhook reconciliation, and incident forensics. Never purge active dispute windows. |
| **Owner / Staff Accounts & Cafe Settings** (`cafes`, `cafe_users`, `subscriptions`, `tos_acceptances`) | Neon Postgres | Active lifetime + legal/billing hold | Preserves tenant isolation, billing history, and ToS consent proofs. |
| **Ephemeral Security & Anti-Abuse State** (`rate_limits`, `password_reset_tokens`, expired verification OTP fields) | Neon Postgres | Short-lived (minutes to days) | Single-use tokens expire automatically (`10m` OTP, `30m` password reset). Table rows remain harmless until explicit manual cleanup if desired. |
| **Uploaded Media** (menu images, videos, logos) | Vercel Blob (or legacy base64 data URLs in `menu_items`/`cafes`) | While referenced by an active cafe/item | Unreferenced blobs after item/cafe offboarding should be audited before manual cleanup. |

---

## 2. Cafe Owner Self-Serve Data Export

Authenticated cafe owners (`role = 'owner'`, permission `billing:manage`) can export their cafe's structured JSON dataset via:

- **UI:** `/:cafe_slug/settings` (Export Cafe Data button)
- **API:** `GET /api/cafe/export` (returns JSON snapshot including cafe metadata, categories, menu items, tables, and the latest `2,000` orders; excludes password hashes, JWT secrets, and internal tokens)

---

## 3. Cafe Offboarding Procedure

1. **Cancel Subscription (if billing enabled):** Owner or Super-Admin cancels active Razorpay billing at period end or suspends the cafe (`canceled` / `suspended`).
2. **Download Final Export:** Owner exports JSON via `GET /api/cafe/export` (and downloads CSV/PDF tax bills as needed).
3. **Disable Access Without Deleting Audit Trail:**
   - Rotate passwords / run `logout-all` (`token_version` increment) or mark non-owner staff `is_active = false`.
   - Retain financial and GST invoice rows for CA-approved statutory duration before archival.
4. **Archived Cold Storage (Manual):** Take a Neon branch snapshot or encrypted logical export (`pg_dump`) to cold archive before any future manual row removal.

---

## 4. Customer Data Deletion / Correction Requests

Customer QR orders may store an optional display name (`orders.customer_name`), table identifier, and itemized order/UTR reference. Customer names are not indexed globally and are visible only to the cafe staff and authorized platform operators.

If a customer submits a data correction or erasure request (`/contact`):

1. **Verify Identity:** Confirm the specific `cafe_id`, approximate order timestamp, table, or order reference so unrelated orders are not altered.
2. **Check Tax / Dispute Hold:** Determine whether anonymizing `customer_name` violates GST invoice / financial record retention. **Consult a CA / tax advisor before altering any tax-bearing GST invoice record.**
3. **Anonymize Rather Than Hard-Delete:** Where permitted (e.g., non-tax display name on non-disputed orders), redact `orders.customer_name` cleanly (`'Customer (Redacted)'`) without breaking foreign keys, GST invoice sequence numbers, or revenue ledgers.
4. **Log Request Completion:** Record the ticket reference without storing personal customer data inside logs.
