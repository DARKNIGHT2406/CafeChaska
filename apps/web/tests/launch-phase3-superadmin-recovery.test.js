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
const { POST: superLogin } = await import('@/app/api/superadmin/login/route.js');
const { GET: superListCafes, POST: superAddCafe } = await import('@/app/api/superadmin/cafes/route.js');
const { POST: superCafeAction } = await import('@/app/api/superadmin/cafes/[slug]/action/route.js');
const { POST: cafeLogin } = await import('@/app/api/auth/login/route.js');
const { POST: forgotPasswordRoute } = await import('@/app/api/auth/forgot-password/route.js');
const { POST: changePasswordRoute } = await import('@/app/api/auth/change-password/route.js');
const { GET: cafeOrdersRoute } = await import('@/app/api/orders/[cafeId]/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sqlFiles = [
    '001_schema_and_indexes.sql',
    '003_cafe_users_and_roles.sql',
    '004_owner_contact_and_reset_tokens.sql',
    '005_plans_subscriptions_and_onboarding.sql',
    '005b_platform_admins.sql',
    '007_signup_and_verification_guards.sql',
    '010_superadmin_temp_password.sql',
];

function extractCookie(res, name) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(new RegExp(`${name}=([^;]+)`));
    return match ? match[1] : '';
}

function makeReq(url, { method = 'POST', cookie, body, ip = '198.51.100.90' } = {}) {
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

describe('Launch Fixes Phase 3: Super-Admin Add Cafe, >250 paging & account recovery fallback (PGlite)', () => {
    let pg;
    let platformCookie;
    const savedEnv = {};

    beforeAll(async () => {
        savedEnv.PLATFORM_JWT_SECRET = process.env.PLATFORM_JWT_SECRET;
        savedEnv.RESEND_API_KEY = process.env.RESEND_API_KEY;
        savedEnv.MAIL_FROM = process.env.MAIL_FROM;
        process.env.PLATFORM_JWT_SECRET = 'phase3_platform_secret_minimum_32_chars!';

        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        for (const f of sqlFiles) {
            const sqlText = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
            for (const stmt of splitSqlStatements(sqlText)) {
                await activeSql.query(stmt);
            }
        }

        const adminHash = bcrypt.hashSync('SuperAdminReauth123!', 4);
        await activeSql`
            INSERT INTO platform_admins (id, email, name, password_hash, is_active, token_version)
            VALUES (${crypto.randomUUID()}, 'founder@cafechaska.in', 'Founder', ${adminHash}, true, 1)
        `;

        const loginRes = await superLogin(
            makeReq('http://localhost:3000/api/superadmin/login', {
                body: { email: 'founder@cafechaska.in', password: 'SuperAdminReauth123!' },
            })
        );
        expect(loginRes.status).toBe(200);
        platformCookie = `platform_token=${extractCookie(loginRes, 'platform_token')}`;
    }, 30000);

    afterEach(() => {
        setEmailProviderForTests(null);
    });

    afterAll(async () => {
        for (const [k, v] of Object.entries(savedEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        await pg?.close();
    });

    it('creates a cafe + owner + subscription atomically with a one-time random password (never default=slug) and requires change on login', async () => {
        const res = await superAddCafe(
            makeReq('http://localhost:3000/api/superadmin/cafes', {
                cookie: platformCookie,
                body: {
                    cafeName: 'Roastery Club',
                    ownerName: 'Asha Rao',
                    email: 'asha@roastery.test',
                    phone: '+91 9822001122',
                    planCode: 'starter',
                    billingMode: 'trial',
                    trialDays: 14,
                },
            })
        );
        expect(res.status).toBe(201);
        const created = await res.json();
        expect(created.cafe.slug).toBe('ROASTERY-CLUB');
        expect(created.temporaryPassword).toBeTruthy();
        expect(created.temporaryPassword).not.toBe(created.cafe.slug);

        // Login works with one-time password, and enforces mustChangePassword before operational routes
        const ownerLogin = await cafeLogin(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'ROASTERY-CLUB', password: created.temporaryPassword },
            })
        );
        expect(ownerLogin.status).toBe(200);
        const ownerJson = await ownerLogin.json();
        expect(ownerJson.user?.mustChangePassword).toBe(true);
        const oldTokenCookie = `token=${extractCookie(ownerLogin, 'token')}`;

        const blockedOrders = await cafeOrdersRoute(
            makeReq('http://localhost:3000/api/orders/ROASTERY-CLUB', {
                method: 'GET',
                cookie: oldTokenCookie,
            }),
            { params: Promise.resolve({ cafeId: 'ROASTERY-CLUB' }) }
        );
        expect(blockedOrders.status).toBe(403);
    });

    it('searches and paginates cleanly beyond 250 cafes in /api/superadmin/cafes', async () => {
        // Bulk insert 260 lightweight cafes to prove >250 visibility and paging
        const values = [];
        for (let i = 1; i <= 260; i++) {
            const slug = `BULK-${String(i).padStart(3, '0')}`;
            values.push(`('c-bulk-${i}', '${slug}', 'Bulk Cafe ${i}', 'unused-hash', NOW() - (${i} * INTERVAL '1 second'))`);
        }
        await activeSql.query(
            `INSERT INTO cafes (id, slug, name, password, created_at) VALUES ${values.join(',')} ON CONFLICT (slug) DO NOTHING`
        );

        const page1Res = await superListCafes(
            makeReq('http://localhost:3000/api/superadmin/cafes?page=1&pageSize=100', {
                method: 'GET',
                cookie: platformCookie,
            })
        );
        expect(page1Res.status).toBe(200);
        const page1 = await page1Res.json();
        expect(page1.totalCount).toBeGreaterThanOrEqual(261);
        expect(page1.totalPages).toBeGreaterThanOrEqual(3);
        expect(page1.cafes).toHaveLength(100);

        const page3Res = await superListCafes(
            makeReq('http://localhost:3000/api/superadmin/cafes?page=3&pageSize=100', {
                method: 'GET',
                cookie: platformCookie,
            })
        );
        const page3 = await page3Res.json();
        expect(page3.cafes.length).toBeGreaterThanOrEqual(60);

        const searchRes = await superListCafes(
            makeReq('http://localhost:3000/api/superadmin/cafes?q=BULK-259', {
                method: 'GET',
                cookie: platformCookie,
            })
        );
        const searched = await searchRes.json();
        expect(searched.cafes.map((c) => c.slug)).toContain('BULK-259');
    });

    it('fails clearly with 503 on forgot-password when email is unconfigured, and supports super-admin re-auth expiring temp password with session revocation & audit logs', async () => {
        setEmailProviderForTests(null);
        delete process.env.RESEND_API_KEY;
        delete process.env.MAIL_FROM;

        const forgotUnconf = await forgotPasswordRoute(
            makeReq('http://localhost:3000/api/auth/forgot-password', {
                body: { cafeId: 'ROASTERY-CLUB', email: 'asha@roastery.test' },
            })
        );
        expect(forgotUnconf.status).toBe(503);
        const unconfBody = await forgotUnconf.json();
        expect(unconfBody.message).toMatch(/RESEND_API_KEY|MAIL_FROM/i);

        // Wrong super-admin password fails re-authentication with 401
        const badReauth = await superCafeAction(
            makeReq('http://localhost:3000/api/superadmin/cafes/ROASTERY-CLUB/action', {
                cookie: platformCookie,
                body: { action: 'issue_temp_password', adminPassword: 'WrongAdminPassword!', ttlHours: 12 },
            }),
            { params: Promise.resolve({ slug: 'ROASTERY-CLUB' }) }
        );
        expect(badReauth.status).toBe(401);

        // First obtain an active owner session by changing password cleanly
        const preTempRes = await superCafeAction(
            makeReq('http://localhost:3000/api/superadmin/cafes/ROASTERY-CLUB/action', {
                cookie: platformCookie,
                body: { action: 'issue_temp_password', adminPassword: 'SuperAdminReauth123!', ttlHours: 24 },
            }),
            { params: Promise.resolve({ slug: 'ROASTERY-CLUB' }) }
        );
        expect(preTempRes.status).toBe(200);
        const tempBody1 = await preTempRes.json();
        expect(tempBody1.temporaryPassword).toBeTruthy();
        expect(tempBody1.revokedOldSessions).toBe(true);

        const login1 = await cafeLogin(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'ROASTERY-CLUB', password: tempBody1.temporaryPassword },
            })
        );
        expect(login1.status).toBe(200);
        const session1Cookie = `token=${extractCookie(login1, 'token')}`;

        // Complete forced password change
        const chgRes = await changePasswordRoute(
            makeReq('http://localhost:3000/api/auth/change-password', {
                cookie: session1Cookie,
                body: {
                    currentPassword: tempBody1.temporaryPassword,
                    newPassword: 'PermanentOwnerPass99!',
                },
            })
        );
        expect(chgRes.status).toBe(200);
        const permCookie = `token=${extractCookie(chgRes, 'token')}`;

        // Now issue a second super-admin temp password -> revokes permCookie immediately!
        const temp2Res = await superCafeAction(
            makeReq('http://localhost:3000/api/superadmin/cafes/ROASTERY-CLUB/action', {
                cookie: platformCookie,
                body: { action: 'issue_temp_password', adminPassword: 'SuperAdminReauth123!', ttlHours: 6 },
            }),
            { params: Promise.resolve({ slug: 'ROASTERY-CLUB' }) }
        );
        expect(temp2Res.status).toBe(200);
        const tempBody2 = await temp2Res.json();

        const revokedCheck = await cafeOrdersRoute(
            makeReq('http://localhost:3000/api/orders/ROASTERY-CLUB', {
                method: 'GET',
                cookie: permCookie,
            }),
            { params: Promise.resolve({ cafeId: 'ROASTERY-CLUB' }) }
        );
        expect(revokedCheck.status).toBe(401);

        // Audit logs must record the issuance WITHOUT storing the plaintext password
        const logs = await activeSql`
            SELECT action, details FROM platform_audit_logs
            WHERE target_cafe_slug = 'ROASTERY-CLUB' AND action = 'platform_issue_temp_password'
        `;
        expect(logs.length).toBeGreaterThanOrEqual(2);
        for (const l of logs) {
            expect(l.details).not.toContain(tempBody1.temporaryPassword);
            expect(l.details).not.toContain(tempBody2.temporaryPassword);
        }

        // Expired temporary password must be rejected with 401
        await activeSql`
            UPDATE cafe_users
            SET temp_password_expires_at = NOW() - INTERVAL '5 minutes'
            WHERE cafe_id = 'ROASTERY-CLUB' AND role = 'owner'
        `;
        const expiredLogin = await cafeLogin(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'ROASTERY-CLUB', password: tempBody2.temporaryPassword },
            })
        );
        expect(expiredLogin.status).toBe(401);
        expect((await expiredLogin.json()).code).toBe('TEMP_PASSWORD_EXPIRED');
    }, 20000);

    it('rate-limits failed platform administrator re-authentication in issue_temp_password across IPs', async () => {
        for (let i = 0; i < 5; i++) {
            const failRes = await superCafeAction(
                makeReq('http://localhost:3000/api/superadmin/cafes/ROASTERY-CLUB/action', {
                    cookie: platformCookie,
                    ip: `203.0.113.${210 + i}`,
                    body: { action: 'issue_temp_password', adminPassword: `WrongAdminPass-${i}`, ttlHours: 12 },
                }),
                { params: Promise.resolve({ slug: 'ROASTERY-CLUB' }) }
            );
            expect(failRes.status).toBe(401);
        }

        // 6th attempt must be blocked with 429 even from a different IP or with the valid password
        const blockedRes = await superCafeAction(
            makeReq('http://localhost:3000/api/superadmin/cafes/ROASTERY-CLUB/action', {
                cookie: platformCookie,
                ip: '203.0.113.250',
                body: { action: 'issue_temp_password', adminPassword: 'SuperAdminReauth123!', ttlHours: 12 },
            }),
            { params: Promise.resolve({ slug: 'ROASTERY-CLUB' }) }
        );
        expect(blockedRes.status).toBe(429);
    }, 20000);
});
