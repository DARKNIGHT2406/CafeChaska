# CafeChaska Monitoring & Alerting Guide

Operational reference for uptime monitoring, Sentry alert configuration, and on-call escalation.

---

## 1. External Uptime Monitors (UptimeRobot / BetterStack)

### Public Liveness Check (`GET /api/health`)
- **URL:** `https://<your-production-domain>/api/health`
- **Method:** `GET`
- **Interval:** Every `1`–`5` minutes (at least 2 probe regions).
- **Timeout:** `5` seconds.
- **Expected Response:** HTTP `200`, JSON containing `"status": "ok"`.
- **Behavior:** Does not touch Neon Postgres; measures Vercel Edge/Node availability and basic app serving.

### Deep Dependency & Schema Check (`GET /api/health/deep`)
- **URL:** `https://<your-production-domain>/api/health/deep`
- **Method:** `GET`
- **Custom Request Header:** `x-health-token: <HEALTH_CHECK_TOKEN>` (stored securely in monitor secrets — never paste in URL query params).
- **Interval:** Every `5`–`15` minutes.
- **Timeout:** `10` seconds.
- **Expected Response:** HTTP `200`, JSON `"status": "ok"` with `checks.database === "pass"` and `checks.migrations === "pass"`.
- **Fail-Closed Notes:**
  - Returns HTTP `404` when `HEALTH_CHECK_TOKEN` is unset on Vercel.
  - Returns HTTP `401` if the header is missing or does not match in constant time.
  - Returns HTTP `503` if Neon is unreachable or `_migrations` lags behind the latest eligible migration file.

---

## 2. Recommended Sentry Alert Rules

Configure these rules inside Sentry under **Alerts → Create Alert** (`environment:production`):

1. **New Unhandled Production Issue**
   - **Trigger:** When a new issue is created in `environment:production`.
   - **Action:** Notify `{{OPS_SLACK_CHANNEL}}` immediately.
2. **Unexpected 5xx Error Spike**
   - **Trigger:** Error event count exceeds `15` events within `5` minutes (filter `level:error`).
   - **Action:** Page `{{PRIMARY_ONCALL}}` and notify `{{OPS_SLACK_CHANNEL}}`.
3. **Billing & Webhook Failures (Critical Revenue Path)**
   - **Trigger:** Any event matching `tags[route]:/api/billing/webhook` OR `tags[route]:/api/billing/subscribe` OR `tags[route]:/api/billing/cancel`.
   - **Action:** Immediately alert `{{PRIMARY_ONCALL}}` and `{{SECONDARY_ONCALL}}`.
4. **Checkout & Payment Verification Failures**
   - **Trigger:** `>= 5` error events within `10` minutes matching `tags[route]:/api/orders*` or `/api/cafe/upi`.
   - **Action:** Notify `{{PRIMARY_ONCALL}}` via email / SMS / Slack webhook.
5. **Daily Cleanup Cron Failure**
   - **Trigger:** Any error tagged `tags[route]:/api/cron/cleanup` OR missing cron heartbeat in Vercel Logs.
   - **Action:** Post to `{{OPS_SLACK_CHANNEL}}` for next-business-day triage.

---

## 3. On-Call Escalation Contacts (Replace Before Launch)

| Role | Contact / Handle | Escalation Window |
| :--- | :--- | :--- |
| Primary On-Call Engineer | `{{PRIMARY_ONCALL}}` (`{{PRIMARY_EMAIL_OR_PHONE}}`) | Immediate (0–15 min) |
| Secondary / Backup On-Call | `{{SECONDARY_ONCALL}}` (`{{SECONDARY_EMAIL_OR_PHONE}}`) | After 15 min unacknowledged |
| Incident Channel | `{{OPS_SLACK_CHANNEL}}` / `{{OPS_ALERT_EMAIL}}` | All SEV-1 / SEV-2 alerts |

---

## 4. Scheduled Vercel Cron Verification

- **Schedule:** Daily at `03:00 UTC` (`08:30 IST`) via `apps/web/vercel.json` (`GET /api/cron/cleanup`).
- **Required Env Variable:** Set `CRON_SECRET` in Vercel **Production** (and Staging if desired). Vercel automatically sends `Authorization: Bearer <CRON_SECRET>` to cron invocations.
- **Verification:** Check Vercel Dashboard → **Cron Jobs** → Logs for structured JSON `CLEANUP_OK` entries showing counts deleted (`rateLimitsDeleted`, `passwordResetTokensDeleted`, `emailOutboxDeleted`). Zero business rows (`orders`, `cafes`, `cafe_users`, `subscriptions`, `billing_events`, audit logs) are ever touched.
