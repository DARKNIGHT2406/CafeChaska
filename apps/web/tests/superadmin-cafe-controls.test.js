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
const { POST: cafeLogin } = await import('@/app/api/auth/login/route.js');
const { GET: cafeMe } = await import('@/app/api/auth/me/route.js');
const { GET: listTables, POST: createTable } = await import('@/app/api/tables/[id]/route.js');
const { GET: publicLookupTable } = await import('@/app/api/tables/[id]/[tableId]/route.js');
const { POST: superLogin } = await import('@/app/api/superadmin/login/route.js');
const { GET: superCafeDetail, PATCH: superUpdateCafe } = await import('@/app/api/superadmin/cafes/[slug]/route.js');
const { GET: superListUsers, POST: superCreateUser, PATCH: superPatchUser } = await import(
    '@/app/api/superadmin/cafes/[slug]/users/route.js'
);
const { PATCH: superPatchSubscription } = await import('@/app/api/superadmin/cafes/[slug]/subscription/route.js');
const { GET: superGetLogs } = await import('@/app/api/superadmin/cafes/[slug]/logs/route.js');
const { PLATFORM_COOKIE_NAME, signPlatformPending2faToken } = await import('@/lib/platformAuth');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const TEST_TOTP_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const ADMIN_EMAIL = 'ops1b@cafechaska.in';
const ADMIN_PASS = 'Phase1BAdminPass123!';
const CAFE_PASS = 'CafeOwner1BPass123!';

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

function makeReq(url, { method = 'POST', cookie = '', body, ip = '198.51.100.60' } = {}) {
    const headers = new Headers({
        origin: 'http://localhost:3000',
        'x-vercel-forwarded-for': ip,
    });
    if (cookie) headers.set('cookie', cookie);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

async function applyMigrations(pg, files) {
    for (const f of files) {
        const sqlText = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
        for (const stmt of splitSqlStatements(sqlText)) {
            await pg.exec(stmt);
        }
    }
}

describe('Phase 1B: Super-Admin Cafe Controls, Base 20 + Extra QR Quota & Transactional Audits (PGlite)', () => {
    const savedEnv = {
        JWT_SECRET: process.env.JWT_SECRET,
        PLATFORM_JWT_SECRET: process.env.PLATFORM_JWT_SECRET,
        TOTP_ENCRYPTION_KEY: process.env.TOTP_ENCRYPTION_KEY,
        BILLING_ENABLED: process.env.BILLING_ENABLED,
    };
    let sentEmails = [];

    afterEach(() => {
        setEmailProviderForTests(null);
        for (const [k, v] of Object.entries(savedEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    });

    describe('Pre-migration 015 graceful fallback', () => {
        it('enforces default 20-table limit and serves superadmin detail gracefully before migration 015 runs', async () => {
            process.env.JWT_SECRET = 'cafe_jwt_secret_minimum_32_characters!';
            process.env.PLATFORM_JWT_SECRET = 'platform_super_secret_minimum_32_chars!';
            process.env.BILLING_ENABLED = 'false';

            const instance = await createInMemoryPostgres();
            activeSql = instance.sql;

            const pre015 = fs
                .readdirSync(migrationsDir)
                .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys') && f !== '015_cafe_qr_quota.sql')
                .sort();
            await applyMigrations(instance.pg, pre015);

            const cafeHash = bcrypt.hashSync(CAFE_PASS, 4);
            const adminHash = bcrypt.hashSync(ADMIN_PASS, 4);
            await instance.pg.query(
                `INSERT INTO cafes (id, slug, name, password, token_version) VALUES ('c-pre15', 'CAFE_PRE15', 'Pre15 Cafe', $1, 1)`,
                [cafeHash]
            );
            await instance.pg.query(
                `INSERT INTO cafe_users (id, cafe_id, name, username, password_hash, role, is_active, token_version)
                 VALUES ('owner-pre15', 'CAFE_PRE15', 'Owner', 'owner', $1, 'owner', true, 1)`,
                [cafeHash]
            );
            await instance.pg.query(
                `INSERT INTO platform_admins (id, email, name, password_hash, is_active, token_version)
                 VALUES ($1, $2, 'Ops', $3, true, 1)`,
                [crypto.randomUUID(), ADMIN_EMAIL, adminHash]
            );

            const cafeRes = await cafeLogin(
                makeReq('http://localhost:3000/api/auth/login', {
                    body: { cafeId: 'CAFE_PRE15', password: CAFE_PASS },
                })
            );
            const cafeToken = extractCookie(cafeRes, 'token');

            const adminRes = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
                })
            );
            const adminToken = extractCookie(adminRes, PLATFORM_COOKIE_NAME);

            const listRes = await listTables(
                makeReq('http://localhost:3000/api/tables/CAFE_PRE15', { method: 'GET', cookie: `token=${cafeToken}` }),
                { params: Promise.resolve({ id: 'CAFE_PRE15' }) }
            );
            expect(listRes.status).toBe(200);
            expect(listRes.headers.get('x-qr-limit')).toBe('20');

            const detailRes = await superCafeDetail(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_PRE15', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                }),
                { params: Promise.resolve({ slug: 'CAFE_PRE15' }) }
            );
            expect(detailRes.status).toBe(200);
            const detail = await detailRes.json();
            expect(detail.cafe.quotaSchemaReady).toBe(false);
            expect(detail.cafe.effectiveQrLimit).toBe(20);

            const quotaPatchRes = await superPatchSubscription(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_PRE15/subscription', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { action: 'update_qr_quota', extraQrQuota: 10, reason: 'Add extra tables' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_PRE15' }) }
            );
            expect(quotaPatchRes.status).toBe(503);

            await instance.pg.close();
        }, 20000);
    });

    describe('Full migration 015 QR quota & superadmin cafe controls', () => {
        let pg;
        let adminId;
        let adminToken;
        let cafeToken;

        beforeAll(async () => {
            const instance = await createInMemoryPostgres();
            pg = instance.pg;
            activeSql = instance.sql;

            const allFiles = fs
                .readdirSync(migrationsDir)
                .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys'))
                .sort();
            await applyMigrations(pg, allFiles);
            await applyMigrations(pg, ['015_cafe_qr_quota.sql']); // idempotent rerun
        });

        beforeEach(async () => {
            process.env.JWT_SECRET = 'cafe_jwt_secret_minimum_32_characters!';
            process.env.PLATFORM_JWT_SECRET = 'platform_super_secret_minimum_32_chars!';
            process.env.TOTP_ENCRYPTION_KEY = TEST_TOTP_KEY;
            process.env.BILLING_ENABLED = 'true';
            sentEmails = [];
            setEmailProviderForTests(async (msg) => {
                sentEmails.push(msg);
                return { ok: true, provider: 'fake-test', providerMessageId: `msg-${sentEmails.length}` };
            });

            await pg.exec('DELETE FROM rate_limits');
            await pg.exec('DELETE FROM password_reset_tokens');
            await pg.exec('DELETE FROM orders');
            await pg.exec('DELETE FROM cafe_tables');
            await pg.exec('DELETE FROM subscriptions');
            await pg.exec('DELETE FROM cafe_users');
            await pg.exec('DELETE FROM cafes');
            await pg.exec('DELETE FROM platform_admin_backup_codes');
            await pg.exec('DELETE FROM platform_admins');

            const cafeHash = bcrypt.hashSync(CAFE_PASS, 4);
            await pg.query(
                `INSERT INTO cafes (id, slug, name, password, owner_email, owner_email_verified_at, token_version)
                 VALUES ('cafe-1b', 'CAFE_1B', 'Cafe One B', $1, 'owner1b@cafe.test', NOW(), 1)`,
                [cafeHash]
            );
            await pg.query(
                `INSERT INTO cafe_users (id, cafe_id, name, username, email, email_verified_at, password_hash, role, is_active, token_version)
                 VALUES ('owner-1b', 'CAFE_1B', 'Owner 1B', 'owner', 'owner1b@cafe.test', NOW(), $1, 'owner', true, 1)`,
                [cafeHash]
            );
            await pg.query(
                `INSERT INTO subscriptions (id, cafe_slug, plan_code, status) VALUES ('sub-1b', 'CAFE_1B', 'starter', 'active')`
            );

            adminId = crypto.randomUUID();
            const adminHash = bcrypt.hashSync(ADMIN_PASS, 4);
            await pg.query(
                `INSERT INTO platform_admins (id, email, name, password_hash, is_active, token_version)
                 VALUES ($1, $2, 'Ops 1B', $3, true, 1)`,
                [adminId, ADMIN_EMAIL, adminHash]
            );

            const cafeRes = await cafeLogin(
                makeReq('http://localhost:3000/api/auth/login', {
                    body: { cafeId: 'CAFE_1B', password: CAFE_PASS },
                })
            );
            expect(cafeRes.status).toBe(200);
            cafeToken = extractCookie(cafeRes, 'token');

            const adminRes = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
                })
            );
            expect(adminRes.status).toBe(200);
            adminToken = extractCookie(adminRes, PLATFORM_COOKIE_NAME);
        });

        afterAll(async () => {
            await pg?.close();
        });

        it('blocks table #21 with 403 at default 20 quota, then unlocks creation cleanly when extra_qr_quota is raised with transactional audit', async () => {
            for (let i = 1; i <= 20; i++) {
                const res = await createTable(
                    makeReq('http://localhost:3000/api/tables/CAFE_1B', {
                        cookie: `token=${cafeToken}`,
                        body: { tableNumber: `T-${i}` },
                    }),
                    { params: Promise.resolve({ id: 'CAFE_1B' }) }
                );
                expect(res.status).toBe(201);
            }

            // Table #21 blocked with 403
            const res21 = await createTable(
                makeReq('http://localhost:3000/api/tables/CAFE_1B', {
                    cookie: `token=${cafeToken}`,
                    body: { tableNumber: 'T-21' },
                }),
                { params: Promise.resolve({ id: 'CAFE_1B' }) }
            );
            expect(res21.status).toBe(403);
            const body21 = await res21.json();
            expect(body21.code).toBe('QR_QUOTA_EXCEEDED');
            expect(body21.message).toMatch(/20\/20/);

            // Super-admin raises extra_qr_quota by +10
            const patchRes = await superPatchSubscription(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/subscription', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: {
                        action: 'update_qr_quota',
                        extraQrQuota: 10,
                        reason: 'Customer purchased +10 QR tables add-on',
                    },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(patchRes.status).toBe(200);
            const patchBody = await patchRes.json();
            expect(patchBody.qrQuota.effectiveQrLimit).toBe(30);

            // Table #21 now succeeds!
            const unlockedRes21 = await createTable(
                makeReq('http://localhost:3000/api/tables/CAFE_1B', {
                    cookie: `token=${cafeToken}`,
                    body: { tableNumber: 'T-21' },
                }),
                { params: Promise.resolve({ id: 'CAFE_1B' }) }
            );
            expect(unlockedRes21.status).toBe(201);

            // Transactional audit log recorded exact before_state and after_state
            const logsRes = await superGetLogs(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/logs', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(logsRes.status).toBe(200);
            const logsData = await logsRes.json();
            const quotaLog = logsData.logs.find((l) => l.action === 'platform_update_qr_quota');
            expect(quotaLog).toBeTruthy();
            expect(quotaLog.beforeState).toEqual({ baseQrLimit: 20, extraQrQuota: 0, effectiveQrLimit: 20 });
            expect(quotaLog.afterState).toEqual({ baseQrLimit: 20, extraQrQuota: 10, effectiveQrLimit: 30 });
            expect(quotaLog.details).toContain('+10 QR tables');
        }, 30000);

        it('keeps grandfathered >20 table cafes fully working and only blocks adding new tables above quota', async () => {
            // Seed 25 existing tables directly (simulating pre-015 cafe)
            let lastTableId = '';
            for (let i = 1; i <= 25; i++) {
                lastTableId = `legacy-tbl-${i}`;
                await pg.query(
                    `INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data) VALUES ($1, $2, 'CAFE_1B', 'qr')`,
                    [lastTableId, `Legacy-${i}`]
                );
            }

            // Existing 25 tables read and public QR scan continue working seamlessly
            const listRes = await listTables(
                makeReq('http://localhost:3000/api/tables/CAFE_1B', { method: 'GET', cookie: `token=${cafeToken}` }),
                { params: Promise.resolve({ id: 'CAFE_1B' }) }
            );
            expect(listRes.status).toBe(200);
            const tables = await listRes.json();
            expect(tables).toHaveLength(25);

            const scan25 = await publicLookupTable(
                makeReq(`http://localhost:3000/api/tables/CAFE_1B/${lastTableId}`, { method: 'GET' }),
                { params: Promise.resolve({ id: 'CAFE_1B', tableId: lastTableId }) }
            );
            expect(scan25.status).toBe(200);

            // Adding table #26 is blocked until extra quota exceeds 25
            const block26 = await createTable(
                makeReq('http://localhost:3000/api/tables/CAFE_1B', {
                    cookie: `token=${cafeToken}`,
                    body: { tableNumber: 'New-26' },
                }),
                { params: Promise.resolve({ id: 'CAFE_1B' }) }
            );
            expect(block26.status).toBe(403);

            // Setting extra_qr_quota = 6 -> effective = 26 -> table #26 allowed, table #27 blocked
            const boostRes = await superPatchSubscription(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/subscription', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { action: 'update_qr_quota', extraQrQuota: 6, reason: 'Match 25 existing tables + 1' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(boostRes.status).toBe(200);

            const allow26 = await createTable(
                makeReq('http://localhost:3000/api/tables/CAFE_1B', {
                    cookie: `token=${cafeToken}`,
                    body: { tableNumber: 'New-26' },
                }),
                { params: Promise.resolve({ id: 'CAFE_1B' }) }
            );
            expect(allow26.status).toBe(201);

            const block27 = await createTable(
                makeReq('http://localhost:3000/api/tables/CAFE_1B', {
                    cookie: `token=${cafeToken}`,
                    body: { tableNumber: 'New-27' },
                }),
                { params: Promise.resolve({ id: 'CAFE_1B' }) }
            );
            expect(block27.status).toBe(403);
        });

        it('audits metadata edits, employee creation/deactivation token revocation, reset links, suspend/reactivate, and rejects pre-auth tokens', async () => {
            // 1. Pre-auth 2FA token and unauthenticated requests are strictly rejected on all Phase 1B routes
            const preAuthToken = signPlatformPending2faToken({
                id: adminId,
                email: ADMIN_EMAIL,
                name: 'Ops 1B',
                tokenVersion: 1,
            });
            for (const cookie of ['', `${PLATFORM_COOKIE_NAME}=${preAuthToken}`, `platform_2fa_pending=${preAuthToken}`]) {
                expect(
                    (
                        await superUpdateCafe(
                            makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B', {
                                method: 'PATCH',
                                cookie,
                                body: { name: 'Hacked', reason: 'Attempt' },
                            }),
                            { params: Promise.resolve({ slug: 'CAFE_1B' }) }
                        )
                    ).status
                ).toBe(401);
                expect(
                    (
                        await superListUsers(
                            makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/users', { method: 'GET', cookie }),
                            { params: Promise.resolve({ slug: 'CAFE_1B' }) }
                        )
                    ).status
                ).toBe(401);
                expect(
                    (
                        await superPatchSubscription(
                            makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/subscription', {
                                method: 'PATCH',
                                cookie,
                                body: { action: 'suspend', reason: 'Attempt' },
                            }),
                            { params: Promise.resolve({ slug: 'CAFE_1B' }) }
                        )
                    ).status
                ).toBe(401);
                expect(
                    (
                        await superGetLogs(
                            makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/logs', { method: 'GET', cookie }),
                            { params: Promise.resolve({ slug: 'CAFE_1B' }) }
                        )
                    ).status
                ).toBe(401);
            }

            // 2. Metadata update rejects slug modification & SVG XSS, allows clean profile update with before/after audit
            const badSlug = await superUpdateCafe(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { slug: 'NEW_SLUG', name: 'X', reason: 'Attempt slug hijack' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(badSlug.status).toBe(400);

            const badSvgLogo = await superUpdateCafe(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { logoUrl: 'data:image/svg+xml;base64,PHN2Zz4=', reason: 'XSS test' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(badSvgLogo.status).toBe(400);

            const metaOk = await superUpdateCafe(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: {
                        name: 'Cafe One B Updated',
                        address: 'MG Road, Bengaluru',
                        reason: 'Owner onboarding correction',
                    },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(metaOk.status).toBe(200);

            // 3. Employee creation, login, deactivation (token_version bump revokes session), and verified reset link
            const staffPass = 'StaffMemberSecret99!';
            const createStaffRes = await superCreateUser(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/users', {
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: {
                        name: 'Cashier A',
                        username: 'cashier.a',
                        role: 'manager',
                        password: staffPass,
                        reason: 'Add floor manager',
                    },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(createStaffRes.status).toBe(201);
            const createdStaff = (await createStaffRes.json()).user;
            expect(createdStaff).not.toHaveProperty('password_hash');

            const staffLoginRes = await cafeLogin(
                makeReq('http://localhost:3000/api/auth/login', {
                    body: { cafeId: 'CAFE_1B', username: 'cashier.a', password: staffPass },
                })
            );
            expect(staffLoginRes.status).toBe(200);
            const staffToken = extractCookie(staffLoginRes, 'token');

            // Active manager session works on /api/auth/me before deactivation (returns 200 even with mustChangePassword=true)
            const beforeDeact = await cafeMe(
                makeReq('http://localhost:3000/api/auth/me', { method: 'GET', cookie: `token=${staffToken}` })
            );
            expect(beforeDeact.status).toBe(200);

            // Super-admin deactivates manager -> token_version bumps 1 -> 2
            const deactRes = await superPatchUser(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/users', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: {
                        action: 'set_active',
                        userId: createdStaff.id,
                        isActive: false,
                        reason: 'Staff resigned',
                    },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(deactRes.status).toBe(200);
            const deactBody = await deactRes.json();
            expect(deactBody.user.isActive).toBe(false);
            expect(deactBody.user.tokenVersion).toBe(2);

            // Old manager session token is immediately rejected (401 on deactivated + token_version bumped)
            const afterDeact = await cafeMe(
                makeReq('http://localhost:3000/api/auth/me', { method: 'GET', cookie: `token=${staffToken}` })
            );
            expect(afterDeact.status).toBe(401);

            // Reset link for verified owner succeeds cleanly without returning token
            const resetOwnerRes = await superPatchUser(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/users', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { action: 'send_reset_link', userId: 'owner-1b', reason: 'Owner locked out' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(resetOwnerRes.status).toBe(200);
            const resetJson = await resetOwnerRes.json();
            expect(resetJson.sentToVerifiedEmail).toBe(true);
            expect(resetJson.resetUrl).toBeUndefined();
            expect(sentEmails).toHaveLength(1);

            // 4. Suspend blocks table creation (read-only), Reactivate restores cleanly, metrics reflect paid orders
            await pg.query(
                `INSERT INTO orders (id, cafe_id, table_id, items, total_amount, status, payment_status)
                 VALUES ('ord-1b-paid', 'CAFE_1B', 't1', '[]'::jsonb, 450, 'completed', 'paid')`
            );

            const suspendRes = await superPatchSubscription(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/subscription', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { action: 'suspend', reason: 'Unpaid overdue invoice' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(suspendRes.status).toBe(200);

            const blockedWrite = await createTable(
                makeReq('http://localhost:3000/api/tables/CAFE_1B', {
                    cookie: `token=${cafeToken}`,
                    body: { tableNumber: 'T-SUSP' },
                }),
                { params: Promise.resolve({ id: 'CAFE_1B' }) }
            );
            expect(blockedWrite.status).toBe(402);

            const reactivateRes = await superPatchSubscription(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/subscription', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { action: 'reactivate', reason: 'Invoice paid' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(reactivateRes.status).toBe(200);

            const restoredWrite = await createTable(
                makeReq('http://localhost:3000/api/tables/CAFE_1B', {
                    cookie: `token=${cafeToken}`,
                    body: { tableNumber: 'T-OK' },
                }),
                { params: Promise.resolve({ id: 'CAFE_1B' }) }
            );
            expect(restoredWrite.status).toBe(201);

            const finalDetail = await (
                await superCafeDetail(
                    makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B', {
                        method: 'GET',
                        cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    }),
                    { params: Promise.resolve({ slug: 'CAFE_1B' }) }
                )
            ).json();
            expect(finalDetail.cafe.name).toBe('Cafe One B Updated');
            expect(finalDetail.metrics.paidRevenueInr).toBe(450);
            expect(finalDetail.metrics.totalOrders).toBe(1);
            expect(finalDetail.cafe.tableCount).toBe(1);

            // Check audit logs captured every mutation with beforeState & afterState
            const allLogs = await (
                await superGetLogs(
                    makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/logs', {
                        method: 'GET',
                        cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    }),
                    { params: Promise.resolve({ slug: 'CAFE_1B' }) }
                )
            ).json();
            const actions = allLogs.logs.map((l) => l.action);
            expect(actions).toEqual(
                expect.arrayContaining([
                    'platform_update_cafe_metadata',
                    'platform_create_cafe_user',
                    'platform_deactivate_cafe_user',
                    'platform_send_user_reset_link',
                    'platform_suspend_cafe',
                    'platform_reactivate_cafe',
                ])
            );
        });

        it('serializes concurrent quota delta updates and concurrent table creations under row lock, restores exact pre-suspension plan/status (including no subscription row), and clears owner_email_verified_at when contact email changes', async () => {
            // 1. Changing contact email clears owner_email_verified_at; changing name alone preserves it
            const detailBefore = await (
                await superCafeDetail(
                    makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B', {
                        method: 'GET',
                        cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    }),
                    { params: Promise.resolve({ slug: 'CAFE_1B' }) }
                )
            ).json();
            expect(detailBefore.cafe.ownerEmailVerified).toBe(true);

            await superUpdateCafe(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { name: 'Cafe One B Renamed', reason: 'Keep verified email on name-only update' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            const afterNameOnly = await pg.query(
                `SELECT owner_email_verified_at FROM cafes WHERE slug = 'CAFE_1B'`
            );
            expect(afterNameOnly.rows[0].owner_email_verified_at).not.toBeNull();

            await superUpdateCafe(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { ownerEmail: 'new-contact@cafe.test', reason: 'Updated contact email' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            const afterEmailChange = await pg.query(
                `SELECT owner_email, owner_email_verified_at FROM cafes WHERE slug = 'CAFE_1B'`
            );
            expect(afterEmailChange.rows[0].owner_email).toBe('new-contact@cafe.test');
            expect(afterEmailChange.rows[0].owner_email_verified_at).toBeNull();

            // 2. Concurrent QR quota delta updates (+10 & +10) do not lose updates
            const [q1, q2] = await Promise.all([
                superPatchSubscription(
                    makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/subscription', {
                        method: 'PATCH',
                        cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                        body: { action: 'update_qr_quota', deltaExtraQr: 10, reason: 'Concurrent add-on batch 1' },
                    }),
                    { params: Promise.resolve({ slug: 'CAFE_1B' }) }
                ),
                superPatchSubscription(
                    makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/subscription', {
                        method: 'PATCH',
                        cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                        body: { action: 'update_qr_quota', deltaExtraQr: 10, reason: 'Concurrent add-on batch 2' },
                    }),
                    { params: Promise.resolve({ slug: 'CAFE_1B' }) }
                ),
            ]);
            expect(q1.status).toBe(200);
            expect(q2.status).toBe(200);
            const quotaRow = await pg.query(`SELECT extra_qr_quota FROM cafes WHERE slug = 'CAFE_1B'`);
            expect(Number(quotaRow.rows[0].extra_qr_quota)).toBe(20);

            // Reset quota back to 20 and fill 18 tables, then fire 5 parallel table creations -> strictly 2 succeed (201), 3 get 403
            await pg.query(`UPDATE cafes SET extra_qr_quota = 0 WHERE slug = 'CAFE_1B'`);
            for (let i = 1; i <= 18; i++) {
                await pg.query(
                    `INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data) VALUES ($1, $2, 'CAFE_1B', 'qr')`,
                    [`pre-race-${i}`, `Race-${i}`]
                );
            }
            const tableRaceResults = await Promise.all(
                [19, 20, 21, 22, 23].map((n) =>
                    createTable(
                        makeReq('http://localhost:3000/api/tables/CAFE_1B', {
                            cookie: `token=${cafeToken}`,
                            body: { tableNumber: `Parallel-${n}` },
                        }),
                        { params: Promise.resolve({ id: 'CAFE_1B' }) }
                    )
                )
            );
            expect(tableRaceResults.filter((r) => r.status === 201)).toHaveLength(2);
            expect(tableRaceResults.filter((r) => r.status === 403)).toHaveLength(3);
            const tableCountRow = await pg.query(`SELECT COUNT(*)::int AS cnt FROM cafe_tables WHERE cafe_id = 'CAFE_1B'`);
            expect(tableCountRow.rows[0].cnt).toBe(20);

            // 3A. Suspend & Reactivate restores exact pre-suspension plan/status/trialEndsAt (trialing growth cafe)
            const futureTrialEnd = new Date(Date.now() + 9 * 24 * 60 * 60 * 1000).toISOString();
            await pg.query(
                `UPDATE subscriptions SET plan_code = 'growth', status = 'trialing', trial_ends_at = $1 WHERE cafe_slug = 'CAFE_1B'`,
                [futureTrialEnd]
            );
            const s1 = await superPatchSubscription(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/subscription', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { action: 'suspend', reason: 'Pause trialing cafe' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(s1.status).toBe(200);

            const r1 = await superPatchSubscription(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/subscription', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { action: 'reactivate', reason: 'Resume trial' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(r1.status).toBe(200);
            const restoredTrialSub = await pg.query(
                `SELECT plan_code, status, trial_ends_at FROM subscriptions WHERE cafe_slug = 'CAFE_1B'`
            );
            expect(restoredTrialSub.rows[0].plan_code).toBe('growth');
            expect(restoredTrialSub.rows[0].status).toBe('trialing');
            expect(new Date(restoredTrialSub.rows[0].trial_ends_at).toISOString()).toBe(futureTrialEnd);

            // 3B. Legacy cafe with NO subscription row -> suspend inserts suspended row, reactivate deletes it again!
            await pg.query(`DELETE FROM subscriptions WHERE cafe_slug = 'CAFE_1B'`);
            const sLegacy = await superPatchSubscription(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/subscription', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { action: 'suspend', reason: 'Pause legacy cafe without subscription row' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(sLegacy.status).toBe(200);
            const suspendedLegacyRow = await pg.query(`SELECT status, plan_code FROM subscriptions WHERE cafe_slug = 'CAFE_1B'`);
            expect(suspendedLegacyRow.rows).toHaveLength(1);
            expect(suspendedLegacyRow.rows[0].status).toBe('suspended');

            const rLegacy = await superPatchSubscription(
                makeReq('http://localhost:3000/api/superadmin/cafes/CAFE_1B/subscription', {
                    method: 'PATCH',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    body: { action: 'reactivate', reason: 'Restore legacy state with no subscription row' },
                }),
                { params: Promise.resolve({ slug: 'CAFE_1B' }) }
            );
            expect(rLegacy.status).toBe(200);
            const afterLegacyRestore = await pg.query(`SELECT id FROM subscriptions WHERE cafe_slug = 'CAFE_1B'`);
            expect(afterLegacyRestore.rows).toHaveLength(0);
        });
    });
});
