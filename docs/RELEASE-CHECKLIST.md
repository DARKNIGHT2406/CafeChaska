# CafeChaska Release Checklist

Follow this checklist for every production release to `main`.

---

## 1. Pre-Deploy Checks
- [ ] Pull Request targets `main` from a clean feature branch; GitHub Actions (`Web CI`) is 100% green (`npm audit --omit=dev --audit-level=high`, `lint`, `typecheck`, `migration-safety.test.js`, `vitest`, `build`).
- [ ] Any new SQL migrations are purely additive (`IF NOT EXISTS`), pass `migration-safety.test.js`, and keep backward compatibility with the currently running code (see [MIGRATION-POLICY.md](./MIGRATION-POLICY.md)).
- [ ] Release verified on **Vercel Preview + Neon Staging** (`APP_ENV_LABEL=staging`) per [STAGING.md](./STAGING.md).
- [ ] Fresh Neon Production branch snapshot created before applying any schema change.
- [ ] New environment variables (if any) added to Vercel **Production** BEFORE merging `main`.
- [ ] Feature flags (`SIGNUP_ENABLED`, `BILLING_ENABLED`, `RUN_MIGRATIONS_ON_DEPLOY`) confirmed at intended values.

---

## 2. Deploy Execution
- [ ] If manual migration is preferred (recommended): run `APP_ENV_LABEL=production npm run migrate -- --dry-run` then `npm run migrate` against production Neon before or alongside the deploy. (`002_foreign_keys.sql` stays skipped unless `npm run report-orphans` confirms zero blocking orphans.)
- [ ] Merge PR into `main` cleanly (`--no-ff` or squash merge, never force-push).
- [ ] Watch **Vercel Dashboard → Deployments** until the `main` deployment reaches **`READY`**.

---

## 3. Post-Deploy Smoke Tests
- [ ] `GET /api/health` returns `200` (`{ status: "ok", time, version }`).
- [ ] `GET /api/health/deep` (with `x-health-token`) returns `200` (`checks.database === "pass"`, `checks.migrations === "pass"`).
- [ ] Public pages (`/login`, `/privacy`, `/terms`, `/refund-policy`, `/contact`) return `200`.
- [ ] Unauthenticated protected endpoints (`/api/tables/CAFE001`, `/api/cafe/team`, `/api/cafe/settings`) return `401`.
- [ ] If `SIGNUP_ENABLED=false`, `POST /api/auth/signup` and `POST /api/auth/register` return `403`.
- [ ] Check Sentry (`environment:production`) for zero newly spiked 5xx errors in the first 15 minutes.

---

## 4. Instant Rollback (If Smoke Tests Fail)
1. **Flag Kill-Switch (0 downtime):** Set `SIGNUP_ENABLED=false` and `BILLING_ENABLED=false` if a newly toggled SaaS flag caused the issue.
2. **Vercel Instant Rollback:** Open **Vercel Dashboard → Deployments** → select the prior known-good `READY` deployment → click **Instant Rollback**.
3. Never run destructive SQL to "undo" an additive migration during an incident; old code works safely against additive columns/tables.
4. Notify `{{OPS_SLACK_CHANNEL}}` and log an entry under [INCIDENT-RUNBOOK.md](./INCIDENT-RUNBOOK.md).
