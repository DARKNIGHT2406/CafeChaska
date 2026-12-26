# CafeChaska Incident Response Runbook

Use this playbook during live production incidents. Never share secrets, customer PII, or raw SQL credentials in incident channels.

---

## 1. Severity Levels

| Severity | Definition | Response Target | Contacts |
| :--- | :--- | :--- | :--- |
| **SEV-1 (Critical)** | Complete site outage, login broken for all cafes, customer QR ordering down, or suspected security/credential breach. | Immediate (< 10 min) | `{{INCIDENT_COMMANDER}}`, `{{PRIMARY_ONCALL}}` |
| **SEV-2 (High)** | Razorpay billing webhooks failing, UPI checkout broken, SSE stream failing across cafes, or `/api/health/deep` failing. | < 30 min | `{{PRIMARY_ONCALL}}`, `{{SECONDARY_ONCALL}}` |
| **SEV-3 (Medium)** | Single-feature regression (e.g., AI menu import, email delay) with workaround available. | Same business day | `{{OPS_SLACK_CHANNEL}}` |
| **SEV-4 (Low)** | Non-urgent UI bug, warning log, or documentation issue. | Next sprint | Ticket backlog |

---

## 2. First 15 Minutes (Universal Triage)

1. **Confirm Scope:** Check `GET /api/health` and `GET /api/health/deep` (with `x-health-token`).
2. **Check Recent Deploys & Monitoring:**
   - Open Vercel Deployments: did a deployment ship in the last 60 minutes?
   - Open Sentry (`environment:production`): identify top failing `tags[route]` and `error_code`.
   - Open Neon Console: check CPU/connection saturation or active outage alerts.
3. **Mitigate Before Root-Causing:**
   - If a fresh deploy broke production → execute **Vercel Instant Rollback** immediately.
   - Open an incident thread in `{{OPS_SLACK_CHANNEL}}` assigning an **Incident Commander** (`{{INCIDENT_COMMANDER}}`).

---

## 3. Incident Playbooks

### Playbook A: Payment / Razorpay Webhook or UPI Verification Failure
1. Inspect Sentry for `/api/billing/webhook`, `/api/orders`, and `/api/orders/public/[orderId]/claim-payment`.
2. **UPI Customer Flows:** Verify `cafes.upi_id` is saved cleanly in cafe Settings and `orders` is accepting Counter + UPI orders without 5xx. Remember: counter orders always stay fallback-available even if UPI fails.
3. **Razorpay Webhooks:** Check Razorpay Dashboard → **Webhooks → Recent Deliveries** for HTTP non-200 responses and compare `RAZORPAY_WEBHOOK_SECRET` in Vercel.
   - Because webhook processing is transactional with `billing_events`, failed attempts roll back cleanly — once fixed, use Razorpay **Resend Webhook** safely without duplicate charges/updates.
   - If billing gating locks out a paying cafe in error, temporarily set `BILLING_ENABLED=false` or grant complimentary extension via `/superadmin`.

### Playbook B: Neon Database Outage or Latency Spike
1. Check `https://neonstatus.com` and Neon Console metrics.
2. Verify `/api/health` (Vercel up) vs `/api/health/deep` (DB latency / `503`).
3. If active admin SSE tabs are overloading compute: ask owners temporarily to keep only 1 Order Management tab open; check [PERFORMANCE.md](./PERFORMANCE.md).
4. If schema/data corruption occurred: follow [RESTORE-DRILL.md](./RESTORE-DRILL.md) to restore a timestamped Neon PITR branch.

### Playbook C: Suspected Credential / Token Leak
1. **Contain Immediately:**
   - Rotate compromised keys (`JWT_SECRET`, `PLATFORM_JWT_SECRET`, `DATABASE_URL` password in Neon, `RESEND_API_KEY`, `RAZORPAY_KEY_SECRET`, `BLOB_READ_WRITE_TOKEN`, `HEALTH_CHECK_TOKEN`, `CRON_SECRET`) in Vercel **Production** and redeploy immediately.
   - Rotating `JWT_SECRET` & `PLATFORM_JWT_SECRET` invalidates **all active cafe and super-admin cookies instantly**.
2. **Invalidate All User Sessions & Reset Default/Compromised Passwords:**
   ```sql
   -- Force global session invalidation even before secret rotation if needed:
   UPDATE cafes SET token_version = COALESCE(token_version, 1) + 1;
   UPDATE cafe_users SET token_version = COALESCE(token_version, 1) + 1;
   UPDATE platform_admins SET token_version = COALESCE(token_version, 1) + 1;
   ```
   - Reset any remaining default passwords using `APP_ENV_LABEL=production node scripts/reset-default-passwords.mjs`.
   - For compromised accounts, trigger password resets via owner verified email (`POST /api/auth/forgot-password`).
3. **Audit Logs:** Export/review `cafe_audit_logs`, `payment_audit_logs`, `upi_settings_audit_logs`, and `platform_audit_logs` to determine blast radius before closing the incident.

---

## 4. Incident Communication Template

```text
[STATUS: INVESTIGATING | IDENTIFIED | MONITORING | RESOLVED] — {{SEVERITY}}
Impact: <Brief summary of affected feature/users, e.g. "Admin logins failing in bom1">
Started At (IST): <YYYY-MM-DD HH:MM IST>
Mitigation: <e.g. "Rolled back deployment / Switched to PITR branch / Rotated keys">
Next Update: <In 15 minutes / Issue resolved>
Commander: {{INCIDENT_COMMANDER}} | Support Contact: {{SUPPORT_EMAIL}}
```
