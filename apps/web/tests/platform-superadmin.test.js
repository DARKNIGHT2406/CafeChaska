import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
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

const { setEmailProviderForTests } = await import('@/lib/emailProvider');
const { POST: cafeLogin } = await import('@/app/api/auth/login/route.js');
const { GET: cafeSettings } = await import('@/app/api/cafe/settings/route.js');
const { POST: superLogin } = await import('@/app/api/superadmin/login/route.js');
const { GET: superListCafes } = await import('@/app/api/superadmin/cafes/route.js');
const { GET: superCafeDetail } = await import('@/app/api/superadmin/cafes/[slug]/route.js');
const { POST: superCafeAction } = await import('@/app/api/superadmin/cafes/[slug]/action/route.js');
const { PATCH: superCafeSubscription } = await import('@/app/api/superadmin/cafes/[slug]/subscription/route.js');
const { POST: resetPasswordRoute } = await import('@/app/api/auth/reset-password/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sql001 = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
const sql003 = fs.readFileSync(path.join(migrationsDir, '003_cafe_users_and_roles.sql'), 'utf8');
const sql004 = fs.readFileSync(path.join(migrationsDir, '004_owner_contact_and_reset_tokens.sql'), 'utf8');
const sql005 = fs.readFileSync(path.join(migrationsDir, '005_plans_subscriptions_and_onboarding.sql'), 'utf8');
const sql005b = fs.readFileSync(path.join(migrationsDir, '005b_platform_admins.sql'), 'utf8');
const sql007 = fs.readFileSync(path.join(migrationsDir, '007_signup_and_verification_guards.sql'), 'utf8');
const sql014 = fs.readFileSync(path.join(migrationsDir, '014_superadmin_2fa_and_audit.sql'), 'utf8');
const sql015 = fs.readFileSync(path.join(migrationsDir, '015_cafe_qr_quota.sql'), 'utf8');

function extractCookie(res, name) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(new RegExp(`${name}=([^;]+)`));
    return match ? match[1] : '';
}

function makeReq(url, { method = 'POST', cookie, body, ip = '198.51.100.77' } = {}) {
    const headers = new Headers({
        origin: 'http://localhost:3000',
        'x-forwarded-for': ip,
    });
    if (cookie) headers.set('cookie', cookie);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

describe('Phase 4: Platform Super-Admin isolation, actions, audit logs & rate limits (PGlite)', () => {
    let pg;
    let cafeToken;
    let platformToken;
    let sentEmails = [];

    beforeAll(async () => {
        process.env.PLATFORM_JWT_SECRET = 'platform_super_secret_minimum_32_chars!';
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        for (const stmt of splitSqlStatements(sql001)) await activeSql.query(stmt);

        const cafePassHash = bcrypt.hashSync('CafeOwnerPass123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, upi_id, token_version)
            VALUES ('cafe-p4', 'CAFE_P4', 'Cafe P4', ${cafePassHash}, 'secret@upi', 1)
        `;
        await activeSql`
            INSERT INTO orders (id, cafe_id, table_id, customer_name, items, total_amount, status, payment_status)
            VALUES ('ord-p4-1', 'CAFE_P4', 't-1', 'Secret Customer', '[]'::jsonb, 250, 'completed', 'paid')
        `;

        for (const stmt of splitSqlStatements(sql003)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql004)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql005)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql005b)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql005b)) await activeSql.query(stmt); // idempotent rerun
        for (const stmt of splitSqlStatements(sql007)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql014)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql015)) await activeSql.query(stmt);

        setEmailProviderForTests(async (msg) => {
            sentEmails.push(msg);
            return { ok: true, provider: 'fake-test', providerMessageId: `msg-${sentEmails.length}` };
        });

        const adminHash = bcrypt.hashSync('PlatformAdminPass123!', 4);
        await activeSql`
            INSERT INTO platform_admins (id, email, name, password_hash, is_active, token_version)
            VALUES (${crypto.randomUUID()}, 'ops@cafechaska.in', 'Ops Lead', ${adminHash}, true, 1)
        `;

        const cafeLoginRes = await cafeLogin(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'CAFE_P4', password: 'CafeOwnerPass123!' },
            })
        );
        expect(cafeLoginRes.status).toBe(200);
        cafeToken = extractCookie(cafeLoginRes, 'token');

        const superLoginRes = await superLogin(
            makeReq('http://localhost:3000/api/superadmin/login', {
                body: { email: 'ops@cafechaska.in', password: 'PlatformAdminPass123!' },
            })
        );
        expect(superLoginRes.status).toBe(200);
        platformToken = extractCookie(superLoginRes, 'platform_token');
        expect(platformToken).toBeTruthy();
    }, 30_000);

    afterEach(() => {
        process.env.PLATFORM_JWT_SECRET = 'platform_super_secret_minimum_32_chars!';
        sentEmails = [];
    });

    afterAll(async () => {
        delete process.env.PLATFORM_JWT_SECRET;
        setEmailProviderForTests(null);
        await pg?.close();
    });

    it('enforces complete token separation between cafe auth and platform auth', async () => {
        // Cafe token rejected on superadmin API (even if stuffed into platform_token cookie)
        const cafeToSuper1 = await superListCafes(
            makeReq('http://localhost:3000/api/superadmin/cafes', {
                method: 'GET',
                cookie: `token=${cafeToken}`,
            })
        );
        expect(cafeToSuper1.status).toBe(401);

        const cafeToSuper2 = await superListCafes(
            makeReq('http://localhost:3000/api/superadmin/cafes', {
                method: 'GET',
                cookie: `platform_token=${cafeToken}`,
            })
        );
        expect(cafeToSuper2.status).toBe(401);

        // Platform token rejected on cafe API (even if stuffed into token cookie)
        const superToCafe1 = await cafeSettings(
            makeReq('http://localhost:3000/api/cafe/settings', {
                method: 'GET',
                cookie: `platform_token=${platformToken}`,
            })
        );
        expect(superToCafe1.status).toBe(401);

        const superToCafe2 = await cafeSettings(
            makeReq('http://localhost:3000/api/cafe/settings', {
                method: 'GET',
                cookie: `token=${platformToken}`,
            })
        );
        expect(superToCafe2.status).toBe(401);
    });

    it('lists cafes without exposing hashes, UPI IDs, or customer PII, and executes audited support actions', async () => {
        const listRes = await superListCafes(
            makeReq('http://localhost:3000/api/superadmin/cafes?q=CAFE_P4', {
                method: 'GET',
                cookie: `platform_token=${platformToken}`,
            })
        );
        expect(listRes.status).toBe(200);
        const listText = JSON.stringify(await listRes.json());
        expect(listText).toContain('CAFE_P4');
        expect(listText).not.toContain('secret@upi');
        expect(listText).not.toContain('Secret Customer');
        expect(listText).not.toContain('password');

        const detailRes = await superCafeDetail(
            makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_P4', {
                method: 'GET',
                cookie: `platform_token=${platformToken}`,
            }),
            { params: Promise.resolve({ slug: 'CAFE_P4' }) }
        );
        expect(detailRes.status).toBe(200);
        const detailData = await detailRes.json();
        expect(detailData.cafe.orderCount).toBe(1);
        expect(JSON.stringify(detailData)).not.toContain('secret@upi');
        expect(JSON.stringify(detailData)).not.toContain('Secret Customer');

        // Legacy /action route rejects subscription/suspend actions; PATCH /subscription requires mandatory reason
        const legacySuspend = await superCafeAction(
            makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_P4/action', {
                cookie: `platform_token=${platformToken}`,
                body: { action: 'suspend', reason: 'Legacy test' },
            }),
            { params: Promise.resolve({ slug: 'CAFE_P4' }) }
        );
        expect(legacySuspend.status).toBe(400);

        const missingReasonPlan = await superCafeSubscription(
            makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_P4/subscription', {
                method: 'PATCH',
                cookie: `platform_token=${platformToken}`,
                body: { action: 'change_plan', planCode: 'growth' },
            }),
            { params: Promise.resolve({ slug: 'CAFE_P4' }) }
        );
        expect(missingReasonPlan.status).toBe(400);

        // Actions: change_plan -> suspend -> reactivate (via audited /subscription) -> generate_reset_link
        const planRes = await superCafeSubscription(
            makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_P4/subscription', {
                method: 'PATCH',
                cookie: `platform_token=${platformToken}`,
                body: { action: 'change_plan', planCode: 'growth', reason: 'Upgrading cafe for review' },
            }),
            { params: Promise.resolve({ slug: 'CAFE_P4' }) }
        );
        expect(planRes.status).toBe(200);

        const suspRes = await superCafeSubscription(
            makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_P4/subscription', {
                method: 'PATCH',
                cookie: `platform_token=${platformToken}`,
                body: { action: 'suspend', reason: 'Billing check' },
            }),
            { params: Promise.resolve({ slug: 'CAFE_P4' }) }
        );
        expect(suspRes.status).toBe(200);

        const unsuspRes = await superCafeSubscription(
            makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_P4/subscription', {
                method: 'PATCH',
                cookie: `platform_token=${platformToken}`,
                body: { action: 'reactivate', reason: 'Billing check cleared' },
            }),
            { params: Promise.resolve({ slug: 'CAFE_P4' }) }
        );
        expect(unsuspRes.status).toBe(200);

        // Owner has no verified email yet -> refuse cleanly without creating token or returning any link
        const unverifiedResetRes = await superCafeAction(
            makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_P4/action', {
                cookie: `platform_token=${platformToken}`,
                body: { action: 'generate_reset_link' },
            }),
            { params: Promise.resolve({ slug: 'CAFE_P4' }) }
        );
        expect(unverifiedResetRes.status).toBe(400);
        const unverifiedResetJson = await unverifiedResetRes.json();
        expect(unverifiedResetJson.message).toMatch(/no verified email/i);
        expect(sentEmails.length).toBe(0);

        // Verify owner's email, then trigger reset link -> emailed ONLY to verified email, NEVER returned to superadmin
        await activeSql`
            UPDATE cafe_users
            SET email = 'owner-p4@cafechaska.in', email_verified_at = NOW()
            WHERE cafe_id = 'CAFE_P4' AND role = 'owner'
        `;

        const resetLinkRes = await superCafeAction(
            makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_P4/action', {
                cookie: `platform_token=${platformToken}`,
                body: { action: 'generate_reset_link' },
            }),
            { params: Promise.resolve({ slug: 'CAFE_P4' }) }
        );
        expect(resetLinkRes.status).toBe(200);
        const resetData = await resetLinkRes.json();
        expect(resetData.sentToVerifiedEmail).toBe(true);
        expect(resetData.resetUrl).toBeUndefined();
        expect(resetData.resetPath).toBeUndefined();
        expect(JSON.stringify(resetData)).not.toContain('reset-password');
        expect(JSON.stringify(resetData)).not.toContain('token=');

        expect(sentEmails.length).toBe(1);
        expect(sentEmails[0].to).toBe('owner-p4@cafechaska.in');
        const urlMatch = String(sentEmails[0].text || '').match(/https?:\/\/[^\s]+\/reset-password\?token=([^\s]+)/);
        expect(urlMatch).toBeTruthy();
        const resetToken = decodeURIComponent(urlMatch[1]);

        // Owner uses emailed link to set new password; old cafe session is invalidated!
        const resetExec = await resetPasswordRoute(
            makeReq('http://localhost:3000/api/auth/reset-password', {
                body: { token: resetToken, newPassword: 'BrandNewOwnerPass123!' },
            })
        );
        expect(resetExec.status).toBe(200);

        const staleCafeCheck = await cafeSettings(
            makeReq('http://localhost:3000/api/cafe/settings', {
                method: 'GET',
                cookie: `token=${cafeToken}`,
            })
        );
        expect(staleCafeCheck.status).toBe(401);

        // Verify platform audit logs recorded every action
        const auditRows = await activeSql`
            SELECT action FROM platform_audit_logs WHERE target_cafe_slug = 'CAFE_P4'
        `;
        const actions = auditRows.map((r) => r.action);
        expect(actions).toContain('platform_change_plan');
        expect(actions).toContain('platform_suspend_cafe');
        expect(actions).toContain('platform_reactivate_cafe');
        expect(actions).toContain('platform_generate_reset_link');
    });

    it('strictly rate-limits failed superadmin logins', async () => {
        for (let i = 0; i < 5; i++) {
            const failRes = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    ip: '198.51.100.200',
                    body: { email: 'ops@cafechaska.in', password: 'WrongPassword123!' },
                })
            );
            expect(failRes.status).toBe(401);
        }
        const blockedRes = await superLogin(
            makeReq('http://localhost:3000/api/superadmin/login', {
                ip: '198.51.100.200',
                body: { email: 'ops@cafechaska.in', password: 'PlatformAdminPass123!' },
            })
        );
        expect(blockedRes.status).toBe(429);
    });
});
