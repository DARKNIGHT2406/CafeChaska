import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createInMemoryPostgres } from './helpers/pgliteAdapter.js';
import { splitSqlStatements } from '../scripts/migrate.mjs';

let activeSql;

vi.mock('@/lib/db', async () => {
    const actual = await vi.importActual('@/lib/db');
    return {
        ...actual,
        getSql: () => activeSql,
        ensureSchema: async () => undefined,
    };
});

const { POST: webhookRoute } = await import('@/app/api/billing/webhook/route.js');
const { PATCH: subscriptionPatch } = await import('@/app/api/superadmin/cafes/[slug]/subscription/route.js');
const { POST: revertLogPost } = await import('@/app/api/superadmin/logs/[id]/revert/route.js');
const { POST: platformLogin } = await import('@/app/api/superadmin/login/route.js');
const { hashOrderToken } = await import('@/lib/paymentAudit');

const WEBHOOK_SECRET = 'rzp_webhook_test_secret_batch2';

function signWebhook(rawBody, secret = WEBHOOK_SECRET) {
    return crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

function makeWebhookReq(payload, { eventId, timestampOffsetSec } = {}) {
    const bodyObj =
        typeof payload === 'string'
            ? payload
            : JSON.stringify({
                  ...payload,
                  ...(timestampOffsetSec !== undefined
                      ? { created_at: Math.floor(Date.now() / 1000) + timestampOffsetSec }
                      : {}),
              });
    return new Request('http://localhost:3000/api/billing/webhook', {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'x-razorpay-signature': signWebhook(bodyObj),
            ...(eventId ? { 'x-razorpay-event-id': eventId } : {}),
        },
        body: bodyObj,
    });
}

describe('P1-3: Razorpay webhook hijack, replay timestamp fail-closed, manual suspension & reactivate race (PGlite)', () => {
    let pg;
    let adminCookie;

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
        process.env.BILLING_ENABLED = 'true';
        process.env.PLATFORM_JWT_SECRET = 'platform-test-secret-key-min-32-chars!!';

        const migrationsDir = path.resolve(process.cwd(), 'migrations');
        const files = fs
            .readdirSync(migrationsDir)
            .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys'))
            .sort();
        for (const f of files) {
            for (const stmt of splitSqlStatements(fs.readFileSync(path.join(migrationsDir, f), 'utf8'))) {
                await activeSql.query(stmt);
            }
        }

        const adminHash = bcrypt.hashSync('PlatformAdminPass123!', 4);
        await activeSql`
            INSERT INTO platform_admins (id, email, name, password_hash, role, is_active, token_version)
            VALUES ('pa-1', 'admin@cafechaska.test', 'Super Admin', ${adminHash}, 'super_admin', true, 1)
        `;

        const loginRes = await platformLogin(
            new Request('http://localhost:3000/api/superadmin/login', {
                method: 'POST',
                headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
                body: JSON.stringify({ email: 'admin@cafechaska.test', password: 'PlatformAdminPass123!' }),
            })
        );
        const setCookie = loginRes.headers.get('set-cookie') || '';
        const match = setCookie.match(/platform_token=([^;]+)/);
        adminCookie = match[1];

        const ownerHash = bcrypt.hashSync('CafeOwnerPass123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version)
            VALUES ('c-bill-1', 'BILLCAFE1', 'Bill Cafe One', ${ownerHash}, 1)
        `;
        await activeSql`
            INSERT INTO subscriptions (id, cafe_slug, plan_code, status, razorpay_subscription_id, current_period_end)
            VALUES (
                'sub-row-1',
                'BILLCAFE1',
                'starter',
                'active',
                'sub_new_active',
                NOW() + INTERVAL '5 days'
            )
        `;
        void hashOrderToken;
    }, 30000);

    afterAll(async () => {
        await pg?.close();
    });

    it('rejects missing, non-numeric, or <= 0 created_at webhook timestamps (fail closed)', async () => {
        for (const badCreatedAt of [undefined, null, 'not-a-number', '', 0, -500]) {
            const payload = {
                event: 'subscription.charged',
                ...(badCreatedAt !== undefined ? { created_at: badCreatedAt } : {}),
                payload: { subscription: { entity: { id: 'sub_new_active', notes: { cafe_slug: 'BILLCAFE1' } } } },
            };
            const res = await webhookRoute(makeWebhookReq(payload, { eventId: `evt_bad_ts_${String(badCreatedAt)}` }));
            expect(res.status).toBe(400);
        }
    });

    it('ignores abandoned/old subscription events with cafe_slug notes when row already tracks another subscription ID', async () => {
        const res = await webhookRoute(
            makeWebhookReq(
                {
                    event: 'subscription.halted',
                    payload: {
                        subscription: {
                            entity: {
                                id: 'sub_abandoned_old',
                                notes: { cafe_slug: 'BILLCAFE1' },
                            },
                        },
                    },
                },
                { eventId: 'evt_abandoned_halt', timestampOffsetSec: 0 }
            )
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.unmatched).toBe(true);

        const [subRow] = await activeSql`SELECT status, razorpay_subscription_id FROM subscriptions WHERE cafe_slug = 'BILLCAFE1'`;
        expect(subRow.status).toBe('active');
        expect(subRow.razorpay_subscription_id).toBe('sub_new_active');
    });

    it('preserves manual admin suspension on subscription.charged while updating paid period, and preserves newer period on reactivate', async () => {
        // 1) Admin suspends BILLCAFE1 manually (captures stale current_period_end = +5d in before_state)
        const suspendRes = await subscriptionPatch(
            new Request('http://localhost:3000/api/superadmin/cafes/BILLCAFE1/subscription', {
                method: 'PATCH',
                headers: {
                    origin: 'http://localhost:3000',
                    cookie: `platform_token=${adminCookie}`,
                    'content-type': 'application/json',
                    'x-forwarded-for': '203.0.113.11',
                },
                body: JSON.stringify({ action: 'suspend', reason: 'Manual compliance hold' }),
            }),
            { params: Promise.resolve({ slug: 'BILLCAFE1' }) }
        );
        expect(suspendRes.status).toBe(200);

        const [afterSuspend] = await activeSql`
            SELECT status, suspended_by_admin, current_period_end FROM subscriptions WHERE cafe_slug = 'BILLCAFE1'
        `;
        expect(afterSuspend.status).toBe('suspended');
        expect(afterSuspend.suspended_by_admin).toBe(true);
        const stalePeriodMs = new Date(afterSuspend.current_period_end).getTime();

        // 2) subscription.charged webhook arrives for active Razorpay subscription with a +35d renewal period
        const newerEndSec = Math.floor(Date.now() / 1000) + 35 * 86400;
        const chargeRes = await webhookRoute(
            makeWebhookReq(
                {
                    event: 'subscription.charged',
                    payload: {
                        subscription: {
                            entity: {
                                id: 'sub_new_active',
                                customer_id: 'cust_123',
                                current_end: newerEndSec,
                                notes: { cafe_slug: 'BILLCAFE1' },
                            },
                        },
                    },
                },
                { eventId: 'evt_charged_while_suspended', timestampOffsetSec: 5 }
            )
        );
        expect(chargeRes.status).toBe(200);
        const chargeBody = await chargeRes.json();
        expect(chargeBody.status).toBe('suspended');
        expect(chargeBody.suspendedByAdmin).toBe(true);

        const [whileSuspended] = await activeSql`
            SELECT status, suspended_by_admin, current_period_end FROM subscriptions WHERE cafe_slug = 'BILLCAFE1'
        `;
        expect(whileSuspended.status).toBe('suspended');
        expect(whileSuspended.suspended_by_admin).toBe(true);
        expect(new Date(whileSuspended.current_period_end).getTime()).toBeGreaterThan(stalePeriodMs);

        const auditRows = await activeSql`
            SELECT action, details FROM cafe_audit_logs WHERE cafe_slug = 'BILLCAFE1' ORDER BY created_at DESC LIMIT 1
        `;
        expect(auditRows[0].action).toBe('subscription_payment_while_suspended');

        // 3) Admin reactivates cafe -> status becomes active, suspended_by_admin clears, and newer +35d period is preserved!
        const reactivateRes = await subscriptionPatch(
            new Request('http://localhost:3000/api/superadmin/cafes/BILLCAFE1/subscription', {
                method: 'PATCH',
                headers: {
                    origin: 'http://localhost:3000',
                    cookie: `platform_token=${adminCookie}`,
                    'content-type': 'application/json',
                    'x-forwarded-for': '203.0.113.12',
                },
                body: JSON.stringify({ action: 'reactivate', reason: 'Compliance hold cleared' }),
            }),
            { params: Promise.resolve({ slug: 'BILLCAFE1' }) }
        );
        expect(reactivateRes.status).toBe(200);

        const [afterReactivate] = await activeSql`
            SELECT status, suspended_by_admin, plan_code, razorpay_subscription_id, current_period_end
            FROM subscriptions WHERE cafe_slug = 'BILLCAFE1'
        `;
        expect(afterReactivate.status).toBe('active');
        expect(afterReactivate.suspended_by_admin).toBe(false);
        expect(afterReactivate.plan_code).toBe('starter');
        expect(afterReactivate.razorpay_subscription_id).toBe('sub_new_active');
        expect(new Date(afterReactivate.current_period_end).getTime()).toBe(newerEndSec * 1000);
    });

    it('syncs suspended_by_admin when reverting platform_suspend_cafe, platform_reactivate_cafe, and legacy snapshots', async () => {
        const cafeSlug = 'BILLCAFE_REV';
        const ownerHash = bcrypt.hashSync('CafeOwnerPass123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version)
            VALUES ('c-bill-rev', ${cafeSlug}, 'Revert Sync Cafe', ${ownerHash}, 1)
        `;
        await activeSql`
            INSERT INTO subscriptions (id, cafe_slug, plan_code, status, razorpay_subscription_id, current_period_end, suspended_by_admin)
            VALUES ('sub-rev-1', ${cafeSlug}, 'starter', 'active', 'sub_rev_rzp', NOW() + INTERVAL '10 days', false)
        `;

        const adminHeaders = {
            origin: 'http://localhost:3000',
            cookie: `platform_token=${adminCookie}`,
            'content-type': 'application/json',
            'x-forwarded-for': '203.0.113.15',
        };

        // 1) Admin suspends cafe -> revert clear suspended_by_admin back to false
        const suspRes = await subscriptionPatch(
            new Request(`http://localhost:3000/api/superadmin/cafes/${cafeSlug}/subscription`, {
                method: 'PATCH',
                headers: adminHeaders,
                body: JSON.stringify({ action: 'suspend', reason: 'Hold test one' }),
            }),
            { params: Promise.resolve({ slug: cafeSlug }) }
        );
        expect(suspRes.status).toBe(200);

        const [suspendAudit] = await activeSql`
            SELECT id, before_state, after_state
            FROM platform_audit_logs
            WHERE target_cafe_slug = ${cafeSlug} AND action = 'platform_suspend_cafe'
            ORDER BY created_at DESC LIMIT 1
        `;
        expect(suspendAudit.before_state.suspendedByAdmin).toBe(false);
        expect(suspendAudit.after_state.suspendedByAdmin).toBe(true);

        const revertSuspRes = await revertLogPost(
            new Request(`http://localhost:3000/api/superadmin/logs/${suspendAudit.id}/revert`, {
                method: 'POST',
                headers: adminHeaders,
                body: JSON.stringify({ reason: 'Revert mistaken suspension' }),
            }),
            { params: Promise.resolve({ id: suspendAudit.id }) }
        );
        expect(revertSuspRes.status).toBe(200);

        const [afterRevertSusp] = await activeSql`
            SELECT status, suspended_by_admin FROM subscriptions WHERE cafe_slug = ${cafeSlug}
        `;
        expect(afterRevertSusp.status).toBe('active');
        expect(afterRevertSusp.suspended_by_admin).toBe(false);

        // 2) Re-suspend, reactivate, then revert reactivation -> must restore suspended_by_admin = true
        //    so subscription.charged cannot auto-unsuspend!
        const susp2Res = await subscriptionPatch(
            new Request(`http://localhost:3000/api/superadmin/cafes/${cafeSlug}/subscription`, {
                method: 'PATCH',
                headers: adminHeaders,
                body: JSON.stringify({ action: 'suspend', reason: 'Compliance lock two' }),
            }),
            { params: Promise.resolve({ slug: cafeSlug }) }
        );
        expect(susp2Res.status).toBe(200);

        const reactRes = await subscriptionPatch(
            new Request(`http://localhost:3000/api/superadmin/cafes/${cafeSlug}/subscription`, {
                method: 'PATCH',
                headers: adminHeaders,
                body: JSON.stringify({ action: 'reactivate', reason: 'Premature reactivate' }),
            }),
            { params: Promise.resolve({ slug: cafeSlug }) }
        );
        expect(reactRes.status).toBe(200);

        const [reactAudit] = await activeSql`
            SELECT id, before_state, after_state
            FROM platform_audit_logs
            WHERE target_cafe_slug = ${cafeSlug} AND action = 'platform_reactivate_cafe'
            ORDER BY created_at DESC LIMIT 1
        `;
        expect(reactAudit.before_state.suspendedByAdmin).toBe(true);
        expect(reactAudit.after_state.suspendedByAdmin).toBe(false);

        const revertReactRes = await revertLogPost(
            new Request(`http://localhost:3000/api/superadmin/logs/${reactAudit.id}/revert`, {
                method: 'POST',
                headers: adminHeaders,
                body: JSON.stringify({ reason: 'Restore admin suspension' }),
            }),
            { params: Promise.resolve({ id: reactAudit.id }) }
        );
        expect(revertReactRes.status).toBe(200);

        const [afterRevertReact] = await activeSql`
            SELECT status, suspended_by_admin FROM subscriptions WHERE cafe_slug = ${cafeSlug}
        `;
        expect(afterRevertReact.status).toBe('suspended');
        expect(afterRevertReact.suspended_by_admin).toBe(true);

        const chargeAfterRevertRes = await webhookRoute(
            makeWebhookReq(
                {
                    event: 'subscription.charged',
                    payload: {
                        subscription: {
                            entity: {
                                id: 'sub_rev_rzp',
                                current_end: Math.floor(Date.now() / 1000) + 20 * 86400,
                                notes: { cafe_slug: cafeSlug },
                            },
                        },
                    },
                },
                { eventId: 'evt_charge_after_revert_react', timestampOffsetSec: 15 }
            )
        );
        expect(chargeAfterRevertRes.status).toBe(200);
        const chargeAfterRevertBody = await chargeAfterRevertRes.json();
        expect(chargeAfterRevertBody.status).toBe('suspended');
        expect(chargeAfterRevertBody.suspendedByAdmin).toBe(true);

        // 3) Legacy pre-PR #19 audit log snapshots missing suspendedByAdmin still revert cleanly
        const legacySuspendLogId = 'legacy-susp-log-1';
        await activeSql`
            UPDATE subscriptions SET status = 'suspended', suspended_by_admin = true WHERE cafe_slug = ${cafeSlug}
        `;
        await activeSql`
            INSERT INTO platform_audit_logs (
                id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state
            ) VALUES (
                ${legacySuspendLogId},
                'pa-1',
                'admin@cafechaska.test',
                'platform_suspend_cafe',
                ${cafeSlug},
                '203.0.113.15',
                'Legacy suspend snapshot',
                ${JSON.stringify({ hadSubscriptionRow: true, planCode: 'starter', status: 'active' })}::jsonb,
                ${JSON.stringify({ hadSubscriptionRow: true, planCode: 'starter', status: 'suspended' })}::jsonb
            )
        `;
        const legacySuspRevertRes = await revertLogPost(
            new Request(`http://localhost:3000/api/superadmin/logs/${legacySuspendLogId}/revert`, {
                method: 'POST',
                headers: adminHeaders,
                body: JSON.stringify({ reason: 'Revert legacy suspend' }),
            }),
            { params: Promise.resolve({ id: legacySuspendLogId }) }
        );
        expect(legacySuspRevertRes.status).toBe(200);
        const [afterLegacySuspRevert] = await activeSql`
            SELECT status, suspended_by_admin FROM subscriptions WHERE cafe_slug = ${cafeSlug}
        `;
        expect(afterLegacySuspRevert.status).toBe('active');
        expect(afterLegacySuspRevert.suspended_by_admin).toBe(false);

        const legacyReactLogId = 'legacy-react-log-1';
        await activeSql`
            INSERT INTO platform_audit_logs (
                id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state
            ) VALUES (
                ${legacyReactLogId},
                'pa-1',
                'admin@cafechaska.test',
                'platform_reactivate_cafe',
                ${cafeSlug},
                '203.0.113.15',
                'Legacy reactivate snapshot',
                ${JSON.stringify({ hadSubscriptionRow: true, planCode: 'starter', status: 'suspended' })}::jsonb,
                ${JSON.stringify({ hadSubscriptionRow: true, planCode: 'starter', status: 'active' })}::jsonb
            )
        `;
        const legacyReactRevertRes = await revertLogPost(
            new Request(`http://localhost:3000/api/superadmin/logs/${legacyReactLogId}/revert`, {
                method: 'POST',
                headers: adminHeaders,
                body: JSON.stringify({ reason: 'Revert legacy reactivate' }),
            }),
            { params: Promise.resolve({ id: legacyReactLogId }) }
        );
        expect(legacyReactRevertRes.status).toBe(200);
        const [afterLegacyReactRevert] = await activeSql`
            SELECT status, suspended_by_admin FROM subscriptions WHERE cafe_slug = ${cafeSlug}
        `;
        expect(afterLegacyReactRevert.status).toBe('suspended');
        expect(afterLegacyReactRevert.suspended_by_admin).toBe(true);
    });
});
