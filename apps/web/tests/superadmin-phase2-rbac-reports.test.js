import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
const { GET: superMe } = await import('@/app/api/superadmin/me/route.js');
const { GET: superDashboard } = await import('@/app/api/superadmin/dashboard/route.js');
const { GET: superListCafes, POST: superCreateCafe } = await import('@/app/api/superadmin/cafes/route.js');
const { GET: superCafeDetail, PATCH: superUpdateCafe } = await import('@/app/api/superadmin/cafes/[slug]/route.js');
const { GET: superCafeUsers, POST: superCreateCafeUser, PATCH: superPatchCafeUser } = await import(
    '@/app/api/superadmin/cafes/[slug]/users/route.js'
);
const { PATCH: superPatchSubscription } = await import('@/app/api/superadmin/cafes/[slug]/subscription/route.js');
const { GET: superCafeLogs } = await import('@/app/api/superadmin/cafes/[slug]/logs/route.js');
const { POST: superCafeAction } = await import('@/app/api/superadmin/cafes/[slug]/action/route.js');
const { GET: superGlobalLogs } = await import('@/app/api/superadmin/logs/route.js');
const { POST: superRevertLog } = await import('@/app/api/superadmin/logs/[id]/revert/route.js');
const { GET: superListAdmins, POST: superCreateAdmin, PATCH: superPatchAdmin } = await import(
    '@/app/api/superadmin/users/route.js'
);
const { GET: superCafePayments } = await import('@/app/api/superadmin/cafes/[slug]/payments/route.js');
const { GET: superCafeReports } = await import('@/app/api/superadmin/cafes/[slug]/reports/route.js');
const { PLATFORM_COOKIE_NAME, signPlatformPending2faToken } = await import('@/lib/platformAuth');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const SUPER_EMAIL = 'boss@cafechaska.in';
const SUPPORT_EMAIL = 'helpdesk@cafechaska.in';
const ADMIN_PASS = 'Phase2PlatformAdmin!2026';
const CAFE_PASS = 'Phase2CafeOwner!2026';

function extractCookie(res, name) {
    const headers = typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : [res.headers.get('set-cookie') || ''];
    for (const h of headers) {
        const match = String(h).match(new RegExp(`^${name}=([^;]+)`));
        if (match && match[1]) return match[1];
    }
    const fallback = res.headers.get('set-cookie') || '';
    const match = fallback.match(new RegExp(`${name}=([^;]+)`));
    return match ? match[1] : '';
}

function makeReq(url, { method = 'POST', origin = 'http://localhost:3000', cookie = '', body, ip = '198.51.100.90' } = {}) {
    const headers = new Headers({
        'x-vercel-forwarded-for': ip,
    });
    if (origin) headers.set('origin', origin);
    if (cookie) headers.set('cookie', cookie);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

async function applyMigrations(pg, { exclude = [] } = {}) {
    const files = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys') && !exclude.includes(f))
        .sort();
    for (const f of files) {
        const sqlText = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
        for (const stmt of splitSqlStatements(sqlText)) {
            await pg.exec(stmt);
        }
    }
}

describe('Phase 2: Platform Multi-Admin RBAC, Cafe Payments & CSV/JSON Reports (PGlite)', () => {
    const savedEnv = {
        JWT_SECRET: process.env.JWT_SECRET,
        PLATFORM_JWT_SECRET: process.env.PLATFORM_JWT_SECRET,
        BILLING_ENABLED: process.env.BILLING_ENABLED,
    };

    describe('Pre-migration 016 graceful compatibility', () => {
        afterEach(() => {
            for (const [k, v] of Object.entries(savedEnv)) {
                if (v === undefined) delete process.env[k];
                else process.env[k] = v;
            }
        });

        it('treats existing authenticated platform admins as super_admin when migration 016 has not run yet', async () => {
            process.env.JWT_SECRET = 'cafe_jwt_secret_minimum_32_characters!';
            process.env.PLATFORM_JWT_SECRET = 'platform_super_secret_minimum_32_chars!';
            process.env.BILLING_ENABLED = 'true';

            const instance = await createInMemoryPostgres();
            activeSql = instance.sql;
            await applyMigrations(instance.pg, { exclude: ['016_platform_admin_roles.sql'] });

            const hash = bcrypt.hashSync(ADMIN_PASS, 4);
            await instance.pg.query(
                `INSERT INTO platform_admins (id, email, name, password_hash, is_active, token_version)
                 VALUES ($1, $2, 'Legacy Ops', $3, true, 1)`,
                [crypto.randomUUID(), SUPER_EMAIL, hash]
            );

            const loginRes = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: SUPER_EMAIL, password: ADMIN_PASS },
                })
            );
            expect(loginRes.status).toBe(200);
            const loginJson = await loginRes.json();
            expect(loginJson.admin.role).toBe('super_admin');
            const token = extractCookie(loginRes, PLATFORM_COOKIE_NAME);

            const meRes = await superMe(
                makeReq('http://localhost:3000/api/superadmin/me', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${token}`,
                })
            );
            expect(meRes.status).toBe(200);
            const meJson = await meRes.json();
            expect(meJson.admin.role).toBe('super_admin');
            expect(meJson.admin.roleSchemaReady).toBe(false);

            const listRes = await superListAdmins(
                makeReq('http://localhost:3000/api/superadmin/users', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${token}`,
                })
            );
            expect(listRes.status).toBe(200);
            const listJson = await listRes.json();
            expect(listJson.roleSchemaReady).toBe(false);

            const createRes = await superCreateAdmin(
                makeReq('http://localhost:3000/api/superadmin/users', {
                    method: 'POST',
                    cookie: `${PLATFORM_COOKIE_NAME}=${token}`,
                    body: {
                        email: SUPPORT_EMAIL,
                        name: 'Support One',
                        role: 'support',
                        password: 'SupportValidPassword123!',
                    },
                })
            );
            expect(createRes.status).toBe(503);

            await instance.pg.close();
        }, 20000);
    });

    describe('Full Migration 016 RBAC, Users, Payments & Reports Suite', () => {
        let pg;
        let superAdminId;
        let supportAdminId;
        let superToken;
        let supportToken;
        let sentEmails = [];

        beforeAll(async () => {
            process.env.JWT_SECRET = 'cafe_jwt_secret_minimum_32_characters!';
            process.env.PLATFORM_JWT_SECRET = 'platform_super_secret_minimum_32_chars!';
            process.env.BILLING_ENABLED = 'true';

            const instance = await createInMemoryPostgres();
            pg = instance.pg;
            activeSql = instance.sql;
            await applyMigrations(pg);
        });

        afterAll(async () => {
            setEmailProviderForTests(null);
            if (pg) await pg.close();
            for (const [k, v] of Object.entries(savedEnv)) {
                if (v === undefined) delete process.env[k];
                else process.env[k] = v;
            }
        });

        beforeEach(async () => {
            process.env.JWT_SECRET = 'cafe_jwt_secret_minimum_32_characters!';
            process.env.PLATFORM_JWT_SECRET = 'platform_super_secret_minimum_32_chars!';
            process.env.BILLING_ENABLED = 'true';

            sentEmails = [];
            setEmailProviderForTests(async (mail) => {
                sentEmails.push(mail);
                return { ok: true, id: `mock-${sentEmails.length}` };
            });

            await pg.exec(`
                TRUNCATE TABLE
                    billing_events,
                    password_reset_tokens,
                    orders,
                    cafe_tables,
                    subscriptions,
                    cafe_users,
                    cafes,
                    platform_audit_logs,
                    platform_admins,
                    rate_limits
                CASCADE
            `);

            const adminHash = bcrypt.hashSync(ADMIN_PASS, 4);
            const cafeHash = bcrypt.hashSync(CAFE_PASS, 4);

            superAdminId = crypto.randomUUID();
            supportAdminId = crypto.randomUUID();

            await pg.query(
                `INSERT INTO platform_admins (id, email, name, password_hash, role, is_active, token_version)
                 VALUES
                    ($1, $2, 'Main Super Admin', $5, 'super_admin', true, 1),
                    ($3, $4, 'Support Agent', $5, 'support', true, 1)`,
                [superAdminId, SUPER_EMAIL, supportAdminId, SUPPORT_EMAIL, adminHash]
            );

            await pg.query(
                `INSERT INTO cafes (
                    id, slug, name, password, address, owner_email, owner_email_verified_at,
                    owner_phone, upi_id, upi_payee_name, gst_enabled, gstin, gst_rate,
                    token_version, base_qr_limit, extra_qr_quota
                 ) VALUES (
                    'c-2a', 'aroma-cafe', 'Aroma Brews', $1, '10 Park St', 'owner@aroma.in', NOW(),
                    '9876543210', 'aroma@okhdfcbank', 'Aroma Brews', true, '29ABCDE1234F1Z5', 5,
                    1, 20, 5
                 )`,
                [cafeHash]
            );

            await pg.query(
                `INSERT INTO cafe_users (
                    id, cafe_id, name, username, email, email_verified_at, password_hash, role, is_active, token_version
                 ) VALUES (
                    'u-owner-2a', 'aroma-cafe', 'Aroma Owner', 'owner', 'owner@aroma.in', NOW(), $1, 'owner', true, 1
                 )`,
                [cafeHash]
            );

            await pg.query(
                `INSERT INTO subscriptions (
                    id, cafe_slug, plan_code, status, razorpay_subscription_id, razorpay_customer_id, last_webhook_at
                 ) VALUES (
                    'sub-2a', 'aroma-cafe', 'growth', 'active', 'sub_rzp_123', 'cust_rzp_456', NOW()
                 )`
            );

            const rSuper = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: SUPER_EMAIL, password: ADMIN_PASS },
                })
            );
            superToken = extractCookie(rSuper, PLATFORM_COOKIE_NAME);

            const rSupport = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: SUPPORT_EMAIL, password: ADMIN_PASS },
                    ip: '198.51.100.91',
                })
            );
            supportToken = extractCookie(rSupport, PLATFORM_COOKIE_NAME);
        });

        it('enforces super_admin vs support RBAC across all superadmin routes and rejects pre-2FA tokens', async () => {
            const supportCookie = `${PLATFORM_COOKIE_NAME}=${supportToken}`;
            const pendingToken = signPlatformPending2faToken({ id: superAdminId, email: SUPER_EMAIL });
            const fakeLogId = crypto.randomUUID();

            // Pre-2FA token rejected everywhere with 401
            for (const fnCall of [
                () => superListAdmins(makeReq('http://localhost:3000/api/superadmin/users', { method: 'GET', cookie: `${PLATFORM_COOKIE_NAME}=${pendingToken}` })),
                () => superCafePayments(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/payments', { method: 'GET', cookie: `${PLATFORM_COOKIE_NAME}=${pendingToken}` }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
                () => superCafeReports(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/reports', { method: 'GET', cookie: `${PLATFORM_COOKIE_NAME}=${pendingToken}` }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
            ]) {
                expect((await fnCall()).status).toBe(401);
            }

            // Support role ALLOWED on all read endpoints
            for (const readCall of [
                () => superDashboard(makeReq('http://localhost:3000/api/superadmin/dashboard', { method: 'GET', cookie: supportCookie })),
                () => superListCafes(makeReq('http://localhost:3000/api/superadmin/cafes', { method: 'GET', cookie: supportCookie })),
                () => superCafeDetail(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe', { method: 'GET', cookie: supportCookie }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
                () => superCafeUsers(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/users', { method: 'GET', cookie: supportCookie }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
                () => superCafeLogs(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/logs', { method: 'GET', cookie: supportCookie }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
                () => superGlobalLogs(makeReq('http://localhost:3000/api/superadmin/logs', { method: 'GET', cookie: supportCookie })),
                () => superCafePayments(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/payments', { method: 'GET', cookie: supportCookie }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
                () => superCafeReports(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/reports', { method: 'GET', cookie: supportCookie }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
            ]) {
                expect((await readCall()).status).toBe(200);
            }

            // Support role ALLOWED to send verified owner / employee password reset links
            const ownerResetRes = await superCafeAction(
                makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/action', {
                    cookie: supportCookie,
                    body: { action: 'generate_reset_link' },
                }),
                { params: Promise.resolve({ slug: 'aroma-cafe' }) }
            );
            expect(ownerResetRes.status).toBe(200);

            const empResetRes = await superPatchCafeUser(
                makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/users', {
                    method: 'PATCH',
                    cookie: supportCookie,
                    body: { action: 'send_reset_link', userId: 'u-owner-2a' },
                }),
                { params: Promise.resolve({ slug: 'aroma-cafe' }) }
            );
            expect(empResetRes.status).toBe(200);
            expect(sentEmails).toHaveLength(2);

            // Support role BLOCKED (403) on all mutating / privilege endpoints
            for (const blockedCall of [
                () => superListAdmins(makeReq('http://localhost:3000/api/superadmin/users', { method: 'GET', cookie: supportCookie })),
                () => superCreateAdmin(makeReq('http://localhost:3000/api/superadmin/users', { cookie: supportCookie, body: { email: 'x@cafechaska.in', name: 'X', role: 'support', password: 'AnotherStrongPassword1!' } })),
                () => superPatchAdmin(makeReq('http://localhost:3000/api/superadmin/users', { method: 'PATCH', cookie: supportCookie, body: { adminId: superAdminId, role: 'support' } })),
                () => superCreateCafe(makeReq('http://localhost:3000/api/superadmin/cafes', { cookie: supportCookie, body: { cafeName: 'Blocked', ownerName: 'O', email: 'b@b.in', phone: '9999999999', planCode: 'starter' } })),
                () => superUpdateCafe(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe', { method: 'PATCH', cookie: supportCookie, body: { name: 'Hacked', reason: 'Support edit' } }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
                () => superPatchSubscription(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/subscription', { method: 'PATCH', cookie: supportCookie, body: { action: 'update_qr_quota', extraQrQuota: 50, reason: 'Support bump' } }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
                () => superPatchSubscription(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/subscription', { method: 'PATCH', cookie: supportCookie, body: { action: 'suspend', reason: 'Support suspend' } }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
                () => superCreateCafeUser(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/users', { cookie: supportCookie, body: { name: 'S', username: 'staff1', role: 'staff', password: 'ValidStaffPassword123!' } }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
                () => superPatchCafeUser(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/users', { method: 'PATCH', cookie: supportCookie, body: { action: 'set_active', userId: 'u-owner-2a', isActive: false, reason: 'Support lock' } }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
                () => superCafeAction(makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/action', { cookie: supportCookie, body: { action: 'issue_temp_password', adminPassword: ADMIN_PASS } }), { params: Promise.resolve({ slug: 'aroma-cafe' }) }),
                () => superRevertLog(makeReq(`http://localhost:3000/api/superadmin/logs/${fakeLogId}/revert`, { cookie: supportCookie, body: { reason: 'Support revert' } }), { params: Promise.resolve({ id: fakeLogId }) }),
            ]) {
                expect((await blockedCall()).status).toBe(403);
            }
        });

        it('manages /api/superadmin/users cleanly, revokes tokens on role/active change, and protects last active super_admin', async () => {
            const superCookie = `${PLATFORM_COOKIE_NAME}=${superToken}`;

            // Create weak password rejected (400)
            const weakRes = await superCreateAdmin(
                makeReq('http://localhost:3000/api/superadmin/users', {
                    cookie: superCookie,
                    body: { email: 'new@cafechaska.in', name: 'New Ops', role: 'super_admin', password: 'short' },
                })
            );
            expect(weakRes.status).toBe(400);

            // Create second super_admin
            const createRes = await superCreateAdmin(
                makeReq('http://localhost:3000/api/superadmin/users', {
                    cookie: superCookie,
                    body: {
                        email: 'second.super@cafechaska.in',
                        name: 'Second Super',
                        role: 'super_admin',
                        password: 'SecondSuperValidPass!2026',
                    },
                })
            );
            expect(createRes.status).toBe(201);
            const createJson = await createRes.json();
            const secondSuperId = createJson.user.id;
            expect(createJson.user.passwordHash).toBeUndefined();

            // Duplicate email rejected with 409
            const dupRes = await superCreateAdmin(
                makeReq('http://localhost:3000/api/superadmin/users', {
                    cookie: superCookie,
                    body: {
                        email: 'SECOND.SUPER@cafechaska.in',
                        name: 'Dup',
                        role: 'support',
                        password: 'AnotherValidPassword!2026',
                    },
                })
            );
            expect(dupRes.status).toBe(409);

            // Never leaks password_hash / totp_secret_enc on GET
            const listJson = await (
                await superListAdmins(makeReq('http://localhost:3000/api/superadmin/users', { method: 'GET', cookie: superCookie }))
            ).json();
            expect(listJson.users).toHaveLength(3);
            for (const u of listJson.users) {
                expect(u.passwordHash).toBeUndefined();
                expect(u.password_hash).toBeUndefined();
                expect(u.totp_secret_enc).toBeUndefined();
            }

            // Self-deactivation & self-demotion rejected (400)
            expect(
                (
                    await superPatchAdmin(
                        makeReq('http://localhost:3000/api/superadmin/users', {
                            method: 'PATCH',
                            cookie: superCookie,
                            body: { adminId: superAdminId, isActive: false },
                        })
                    )
                ).status
            ).toBe(400);
            expect(
                (
                    await superPatchAdmin(
                        makeReq('http://localhost:3000/api/superadmin/users', {
                            method: 'PATCH',
                            cookie: superCookie,
                            body: { adminId: superAdminId, role: 'support' },
                        })
                    )
                ).status
            ).toBe(400);

            // Deactivate supportAdmin -> existing supportToken fails IMMEDIATELY (token_version bumped + is_active=false)
            const deactSupport = await superPatchAdmin(
                makeReq('http://localhost:3000/api/superadmin/users', {
                    method: 'PATCH',
                    cookie: superCookie,
                    body: { adminId: supportAdminId, isActive: false },
                })
            );
            expect(deactSupport.status).toBe(200);
            expect(
                (await superDashboard(makeReq('http://localhost:3000/api/superadmin/dashboard', { method: 'GET', cookie: `${PLATFORM_COOKIE_NAME}=${supportToken}` }))).status
            ).toBe(401);

            // Reactivate and demote/promote bumps token_version
            const secondLogin = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: 'second.super@cafechaska.in', password: 'SecondSuperValidPass!2026' },
                    ip: '198.51.100.92',
                })
            );
            const secondToken = extractCookie(secondLogin, PLATFORM_COOKIE_NAME);

            // Concurrent attempt where secondSuper tries to demote superAdminId while superAdminId demotes secondSuperId?
            //Wait: each admin cannot demote self, so add a 3rd active super_admin or deactivate/demote secondSuper -> cannot drop below 1 active super_admin!
            const demoteSecond = await superPatchAdmin(
                makeReq('http://localhost:3000/api/superadmin/users', {
                    method: 'PATCH',
                    cookie: superCookie,
                    body: { adminId: secondSuperId, role: 'support' },
                })
            );
            expect(demoteSecond.status).toBe(200);

            // Second admin's old super_admin JWT fails IMMEDIATELY because token_version incremented!
            expect(
                (await superListAdmins(makeReq('http://localhost:3000/api/superadmin/users', { method: 'GET', cookie: `${PLATFORM_COOKIE_NAME}=${secondToken}` }))).status
            ).toBe(401);

            // Re-promote secondSuperId so 2 active super_admins exist, then remove support & test last-super-admin protection from secondSuper's session:
            await superPatchAdmin(
                makeReq('http://localhost:3000/api/superadmin/users', {
                    method: 'PATCH',
                    cookie: superCookie,
                    body: { adminId: secondSuperId, role: 'super_admin' },
                })
            );
            const secondRelogin = extractCookie(
                await superLogin(
                    makeReq('http://localhost:3000/api/superadmin/login', {
                        body: { email: 'second.super@cafechaska.in', password: 'SecondSuperValidPass!2026' },
                        ip: '198.51.100.93',
                    })
                ),
                PLATFORM_COOKIE_NAME
            );
            // secondRelogin demotes superAdminId -> leaves only secondSuperId (succeeds)
            expect(
                (
                    await superPatchAdmin(
                        makeReq('http://localhost:3000/api/superadmin/users', {
                            method: 'PATCH',
                            cookie: `${PLATFORM_COOKIE_NAME}=${secondRelogin}`,
                            body: { adminId: superAdminId, role: 'support' },
                        })
                    )
                ).status
            ).toBe(200);

            // Now if superAdminId wasn't super_admin (or if a 3rd admin tries to remove secondSuperId), wait: promote superAdminId back and check concurrency lock:
            // Create a 3rd super_admin, have admin#1 try demoting admin#2 AND admin#2 try demoting admin#1? Better: disable 1 so 2 remain, then test 409 when 1 active super_admin remains.
            const admin3Res = await superCreateAdmin(
                makeReq('http://localhost:3000/api/superadmin/users', {
                    cookie: `${PLATFORM_COOKIE_NAME}=${secondRelogin}`,
                    body: { email: 'third@cafechaska.in', name: 'Ops Three', role: 'super_admin', password: 'DeltaFoxtrot!2026Valid' },
                })
            );
            expect(admin3Res.status).toBe(201);
            const admin3 = await admin3Res.json();
            const thirdLogin = extractCookie(
                await superLogin(
                    makeReq('http://localhost:3000/api/superadmin/login', {
                        body: { email: 'third@cafechaska.in', password: 'DeltaFoxtrot!2026Valid' },
                        ip: '198.51.100.94',
                    })
                ),
                PLATFORM_COOKIE_NAME
            );
            // Now 2 active super_admins exist (secondSuperId & third). Second tries to demote Third WHILE Third tries to demote Second concurrently!
            const [resA, resB] = await Promise.all([
                superPatchAdmin(
                    makeReq('http://localhost:3000/api/superadmin/users', {
                        method: 'PATCH',
                        cookie: `${PLATFORM_COOKIE_NAME}=${secondRelogin}`,
                        body: { adminId: admin3.user.id, role: 'support' },
                    })
                ),
                superPatchAdmin(
                    makeReq('http://localhost:3000/api/superadmin/users', {
                        method: 'PATCH',
                        cookie: `${PLATFORM_COOKIE_NAME}=${thirdLogin}`,
                        body: { adminId: secondSuperId, role: 'support' },
                    })
                ),
            ]);
            // Under FOR UPDATE serialization, at most ONE succeeds; if one wins first, the second gets 401 (demoted token_version bumped) or 409 (last super_admin)! Either way >=1 active super_admin MUST remain!
            expect([resA.status, resB.status]).toContain(200);
            const activeSupers = await pg.query(
                `SELECT COUNT(*)::int AS cnt FROM platform_admins WHERE role = 'super_admin' AND is_active = true`
            );
            expect(activeSupers.rows[0].cnt).toBe(1);
        }, 20000);

        it('returns accurate read-only Payment Management summary, billing events, and order payments', async () => {
            await pg.query(
                `INSERT INTO billing_events (id, provider_event_id, event_type, cafe_slug, event_created_at)
                 VALUES ('be-1', 'evt_rzp_999', 'subscription.charged', 'aroma-cafe', NOW())`
            );
            await pg.query(
                `INSERT INTO orders (
                    id, cafe_id, table_id, table_number, items, total_amount, payment_method, payment_status,
                    payment_utr, payment_token_hash, status
                 ) VALUES
                    ('ord-p1', 'aroma-cafe', 'tbl-1', 'T1', '[]', 210.00, 'upi', 'paid', '123456789012', 'secret-hash-never-leak', 'completed'),
                    ('ord-p2', 'aroma-cafe', 'tbl-2', 'T2', '[]', 90.00, 'counter', 'paid', NULL, '', 'completed'),
                    ('ord-p3', 'aroma-cafe', 'tbl-1', 'T1', '[]', 50.00, 'upi', 'claimed', '999888777666', '', 'pending')`
            );

            const res = await superCafePayments(
                makeReq('http://localhost:3000/api/superadmin/cafes/aroma-cafe/payments', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${supportToken}`,
                }),
                { params: Promise.resolve({ slug: 'aroma-cafe' }) }
            );
            expect(res.status).toBe(200);
            const data = await res.json();

            expect(data.subscriptionBilling.razorpaySubscriptionId).toBe('sub_rzp_123');
            expect(data.subscriptionBilling.planCode).toBe('growth');
            expect(data.cafePaymentConfig.upiId).toBe('aroma@okhdfcbank');
            expect(data.cafePaymentConfig.gstEnabled).toBe(true);
            expect(data.customerPaymentSummary).toMatchObject({
                paidOrders: 2,
                claimedOrders: 1,
                totalPaidPaise: 30000,
                upiPaidPaise: 21000,
                counterPaidPaise: 9000,
            });
            expect(data.billingEvents).toHaveLength(1);
            expect(data.billingEvents[0].providerEventId).toBe('evt_rzp_999');
            const rawJson = JSON.stringify(data);
            expect(rawJson).not.toContain('secret-hash-never-leak');
        });

        it('generates accurate orders, gst, and qr_utilization reports in preview, JSON download, and formula-safe CSV', async () => {
            await pg.query(
                `INSERT INTO cafe_tables (id, table_number, cafe_id) VALUES
                    ('tbl-1', 'T-1', 'aroma-cafe'),
                    ('tbl-2', 'T-2', 'aroma-cafe')`
            );

            // Seed one formula-injection payload in table_number / order id and GST breakdown in IST today
            const gstPayload = JSON.stringify({
                enabled: true,
                mode: 'inclusive',
                gstin: '29ABCDE1234F1Z5',
                rate: 5,
                totalTax: 10.0,
                taxableAmount: 200.0,
                grandTotal: 210.0,
            });

            await pg.query(
                `INSERT INTO orders (
                    id, cafe_id, table_id, table_number, items, total_amount,
                    payment_method, payment_status, gst_breakdown, gst_invoice_number, status, created_at
                 ) VALUES
                    ('ord-r1', 'aroma-cafe', 'tbl-1', '=CMD|calc', '[]', 210.00, 'upi', 'paid', $1::jsonb, 'INV-001', 'completed', NOW()),
                    ('ord-r2', 'aroma-cafe', 'tbl-1', 'T-1', '[]', 105.00, 'counter', 'paid', '{"totalTax":5.00}'::jsonb, 'INV-002', 'completed', NOW()),
                    ('ord-r3', 'aroma-cafe', 'tbl-2', 'T-2', '[]', 80.00, 'counter', 'pending', NULL, '', 'pending', NOW() - INTERVAL '10 days')`,
                [gstPayload]
            );

            const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

            // 1. Orders CSV with formula injection sanitization + date filter
            const ordersCsvRes = await superCafeReports(
                makeReq(
                    `http://localhost:3000/api/superadmin/cafes/aroma-cafe/reports?reportType=orders&format=csv&from=${todayIst}&to=${todayIst}`,
                    {
                        method: 'GET',
                        cookie: `${PLATFORM_COOKIE_NAME}=${supportToken}`,
                    }
                ),
                { params: Promise.resolve({ slug: 'aroma-cafe' }) }
            );
            expect(ordersCsvRes.status).toBe(200);
            expect(ordersCsvRes.headers.get('content-type')).toContain('text/csv');
            expect(ordersCsvRes.headers.get('content-disposition')).toContain('attachment; filename="cafechaska-aroma-cafe-orders');
            const ordersCsv = await ordersCsvRes.text();
            expect(ordersCsv).toContain('Order ID,Created At (IST),Table');
            expect(ordersCsv).toContain(`"'=CMD|calc"`); // Formula prefix escaped!
            expect(ordersCsv).not.toContain('ord-r3'); // Excluded by today IST filter

            // 2. GST summary JSON download
            const gstJsonRes = await superCafeReports(
                makeReq(
                    `http://localhost:3000/api/superadmin/cafes/aroma-cafe/reports?reportType=gst&format=json&from=${todayIst}&to=${todayIst}`,
                    {
                        method: 'GET',
                        cookie: `${PLATFORM_COOKIE_NAME}=${supportToken}`,
                    }
                ),
                { params: Promise.resolve({ slug: 'aroma-cafe' }) }
            );
            expect(gstJsonRes.status).toBe(200);
            expect(gstJsonRes.headers.get('content-disposition')).toContain('attachment; filename="cafechaska-aroma-cafe-gst');
            const gstJson = await gstJsonRes.json();
            expect(gstJson.summary).toMatchObject({
                gstEnabled: true,
                gstin: '29ABCDE1234F1Z5',
                totalPaidOrders: 2,
                totalGrossPaise: 31500,
                totalGstPaise: 1500,
                totalTaxablePaise: 30000,
            });
            expect(gstJson.rows[0]).toMatchObject({
                istDate: todayIst,
                paidOrders: 2,
                grossTotalPaise: 31500,
                gstPaise: 1500,
                taxableValuePaise: 30000,
            });

            // 3. QR table utilization preview
            const qrRes = await superCafeReports(
                makeReq(
                    `http://localhost:3000/api/superadmin/cafes/aroma-cafe/reports?reportType=qr_utilization&format=preview`,
                    {
                        method: 'GET',
                        cookie: `${PLATFORM_COOKIE_NAME}=${supportToken}`,
                    }
                ),
                { params: Promise.resolve({ slug: 'aroma-cafe' }) }
            );
            expect(qrRes.status).toBe(200);
            const qrData = await qrRes.json();
            expect(qrData.summary).toMatchObject({
                tableCount: 2,
                effectiveQrLimit: 25,
                totalOrdersInRange: 3,
                totalPaidRevenuePaise: 31500,
            });
            const t1 = qrData.rows.find((r) => r.tableNumber === 'T-1');
            expect(t1.totalOrders).toBe(2);
            expect(t1.paidOrders).toBe(2);
            expect(t1.paidRevenuePaise).toBe(31500);

            // 4. Invalid parameters return 400
            expect(
                (
                    await superCafeReports(
                        makeReq(`http://localhost:3000/api/superadmin/cafes/aroma-cafe/reports?reportType=invalid`, {
                            method: 'GET',
                            cookie: `${PLATFORM_COOKIE_NAME}=${supportToken}`,
                        }),
                        { params: Promise.resolve({ slug: 'aroma-cafe' }) }
                    )
                ).status
            ).toBe(400);
            expect(
                (
                    await superCafeReports(
                        makeReq(`http://localhost:3000/api/superadmin/cafes/aroma-cafe/reports?from=bad-date`, {
                            method: 'GET',
                            cookie: `${PLATFORM_COOKIE_NAME}=${supportToken}`,
                        }),
                        { params: Promise.resolve({ slug: 'aroma-cafe' }) }
                    )
                ).status
            ).toBe(400);
        });
    });
});
