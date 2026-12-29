import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

const { POST: superLogin } = await import('@/app/api/superadmin/login/route.js');
const { PATCH: superUpdateCafe } = await import('@/app/api/superadmin/cafes/[slug]/route.js');
const { POST: superCreateUser } = await import('@/app/api/superadmin/cafes/[slug]/users/route.js');
const { PATCH: superPatchSubscription } = await import('@/app/api/superadmin/cafes/[slug]/subscription/route.js');
const { GET: superGetGlobalLogs } = await import('@/app/api/superadmin/logs/route.js');
const { POST: superRevertLog } = await import('@/app/api/superadmin/logs/[id]/revert/route.js');
const { GET: superDashboard } = await import('@/app/api/superadmin/dashboard/route.js');
const { PLATFORM_COOKIE_NAME, signPlatformPending2faToken } = await import('@/lib/platformAuth');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const ADMIN_EMAIL = 'ops1c@cafechaska.in';
const ADMIN_EMAIL_2 = 'ops1c-second@cafechaska.in';
const ADMIN_PASS = 'Phase1CAdminPass123!';
const CAFE_PASS = 'CafeOwner1CPass123!';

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

function makeReq(url, { method = 'POST', origin = 'http://localhost:3000', cookie = '', body, ip = '198.51.100.80' } = {}) {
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

async function applyAllMigrations(pg) {
    const files = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys'))
        .sort();
    for (const f of files) {
        const sqlText = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
        for (const stmt of splitSqlStatements(sqlText)) {
            await pg.exec(stmt);
        }
    }
}

describe('Phase 1C: Atomic Optimistic Revert, Global Audit Logs & IST Dashboard KPIs (PGlite)', () => {
    const savedEnv = {
        JWT_SECRET: process.env.JWT_SECRET,
        PLATFORM_JWT_SECRET: process.env.PLATFORM_JWT_SECRET,
        BILLING_ENABLED: process.env.BILLING_ENABLED,
    };

    let pg;
    let adminId;
    let adminId2;
    let adminToken;
    let adminToken2;

    beforeAll(async () => {
        process.env.JWT_SECRET = 'cafe_jwt_secret_minimum_32_characters!';
        process.env.PLATFORM_JWT_SECRET = 'platform_super_secret_minimum_32_chars!';
        process.env.BILLING_ENABLED = 'true';

        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;
        await applyAllMigrations(pg);
    });

    afterAll(async () => {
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

        await pg.exec(`
            TRUNCATE TABLE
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
        adminId = crypto.randomUUID();
        adminId2 = crypto.randomUUID();

        await pg.query(
            `INSERT INTO platform_admins (id, email, name, password_hash, is_active, token_version)
             VALUES ($1, $2, 'Ops One', $4, true, 1),
                    ($3, $5, 'Ops Two', $4, true, 1)`,
            [adminId, ADMIN_EMAIL, adminId2, adminHash, ADMIN_EMAIL_2]
        );

        await pg.query(
            `INSERT INTO cafes (id, slug, name, password, address, owner_email, owner_email_verified_at, owner_phone, token_version, base_qr_limit, extra_qr_quota)
             VALUES
                ('c-main', 'chai-point', 'Chai Point Original', $1, '12 MG Road', 'owner@chaipoint.in', '2026-01-10T00:00:00.000Z', '9876543210', 1, 20, 0),
                ('c-legacy', 'legacy-brew', 'Legacy Brew House', $1, '44 Church St', NULL, NULL, NULL, 1, 20, 0)
            `,
            [cafeHash]
        );

        const r1 = await superLogin(
            makeReq('http://localhost:3000/api/superadmin/login', {
                body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
            })
        );
        adminToken = extractCookie(r1, PLATFORM_COOKIE_NAME);

        const r2 = await superLogin(
            makeReq('http://localhost:3000/api/superadmin/login', {
                body: { email: ADMIN_EMAIL_2, password: ADMIN_PASS },
                ip: '198.51.100.81',
            })
        );
        adminToken2 = extractCookie(r2, PLATFORM_COOKIE_NAME);
    });

    it('reverts QR quota, cafe metadata (preserving verified timestamp), and legacy suspend cleanly while keeping logs append-only', async () => {
        // 1. Update QR quota 0 -> 15
        const qRes = await superPatchSubscription(
            makeReq('http://localhost:3000/api/superadmin/cafes/chai-point/subscription', {
                method: 'PATCH',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { action: 'update_qr_quota', extraQrQuota: 15, reason: 'Festival rush extra tables' },
            }),
            { params: Promise.resolve({ slug: 'chai-point' }) }
        );
        expect(qRes.status).toBe(200);

        const logsAfterQuota = await superGetGlobalLogs(
            makeReq('http://localhost:3000/api/superadmin/logs?cafe_slug=chai-point&action=platform_update_qr_quota', {
                method: 'GET',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
            })
        );
        expect(logsAfterQuota.status).toBe(200);
        const quotaLogsData = await logsAfterQuota.json();
        expect(quotaLogsData.logs).toHaveLength(1);
        const quotaLog = quotaLogsData.logs[0];
        expect(quotaLog.is_reversible).toBe(true);
        expect(quotaLog.is_reverted).toBe(false);

        // Revert QR quota with second admin
        const revertQRes = await superRevertLog(
            makeReq(`http://localhost:3000/api/superadmin/logs/${quotaLog.id}/revert`, {
                method: 'POST',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken2}`,
                body: { reason: 'Festival ended, restore base quota' },
            }),
            { params: Promise.resolve({ id: quotaLog.id }) }
        );
        expect(revertQRes.status).toBe(200);
        const revertQJson = await revertQRes.json();
        expect(revertQJson.revertLogId).toBeTruthy();

        const cafeAfterQuotaRevert = await pg.query(
            `SELECT base_qr_limit, extra_qr_quota FROM cafes WHERE slug = 'chai-point'`
        );
        expect(cafeAfterQuotaRevert.rows[0].base_qr_limit).toBe(20);
        expect(cafeAfterQuotaRevert.rows[0].extra_qr_quota).toBe(0);

        // Check computed is_reverted & new 'revert' row
        const logsReverted = await (
            await superGetGlobalLogs(
                makeReq('http://localhost:3000/api/superadmin/logs?cafe_slug=chai-point', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                })
            )
        ).json();
        const updatedQuotaLog = logsReverted.logs.find((l) => l.id === quotaLog.id);
        expect(updatedQuotaLog.is_reverted).toBe(true);
        expect(updatedQuotaLog.reverted_by_log_id).toBe(revertQJson.revertLogId);
        expect(updatedQuotaLog.is_reversible).toBe(false);

        const revertRow = logsReverted.logs.find((l) => l.id === revertQJson.revertLogId);
        expect(revertRow.action).toBe('revert');
        expect(revertRow.revertsLogId).toBe(quotaLog.id);
        expect(revertRow.details).toBe('Festival ended, restore base quota');
        expect(revertRow.is_reversible).toBe(false);

        // 2. Metadata update (changes ownerEmail, clearing verification) -> Revert restores old name & owner_email_verified_at!
        const metaRes = await superUpdateCafe(
            makeReq('http://localhost:3000/api/superadmin/cafes/chai-point', {
                method: 'PATCH',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: {
                    name: 'Chai Point Renamed',
                    ownerEmail: 'newowner@chaipoint.in',
                    reason: 'Typo fix test',
                },
            }),
            { params: Promise.resolve({ slug: 'chai-point' }) }
        );
        expect(metaRes.status).toBe(200);

        const metaLogs = await (
            await superGetGlobalLogs(
                makeReq('http://localhost:3000/api/superadmin/logs?action=platform_update_cafe_metadata', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                })
            )
        ).json();
        expect(metaLogs.logs).toHaveLength(1);
        const revertMetaRes = await superRevertLog(
            makeReq(`http://localhost:3000/api/superadmin/logs/${metaLogs.logs[0].id}/revert`, {
                method: 'POST',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { reason: 'Wrong cafe edited' },
            }),
            { params: Promise.resolve({ id: metaLogs.logs[0].id }) }
        );
        expect(revertMetaRes.status).toBe(200);

        const restoredCafe = await pg.query(
            `SELECT name, owner_email, owner_email_verified_at FROM cafes WHERE slug = 'chai-point'`
        );
        expect(restoredCafe.rows[0].name).toBe('Chai Point Original');
        expect(restoredCafe.rows[0].owner_email).toBe('owner@chaipoint.in');
        expect(new Date(restoredCafe.rows[0].owner_email_verified_at).toISOString()).toBe('2026-01-10T00:00:00.000Z');

        // 3. Suspend legacy cafe (no subscriptions row) -> revert deletes inserted suspended row
        const suspRes = await superPatchSubscription(
            makeReq('http://localhost:3000/api/superadmin/cafes/legacy-brew/subscription', {
                method: 'PATCH',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { action: 'suspend', reason: 'Temporary billing check' },
            }),
            { params: Promise.resolve({ slug: 'legacy-brew' }) }
        );
        expect(suspRes.status).toBe(200);
        const suspLogs = await (
            await superGetGlobalLogs(
                makeReq('http://localhost:3000/api/superadmin/logs?cafe_slug=legacy-brew&action=platform_suspend_cafe', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                })
            )
        ).json();
        expect(suspLogs.logs).toHaveLength(1);

        const revertSusp = await superRevertLog(
            makeReq(`http://localhost:3000/api/superadmin/logs/${suspLogs.logs[0].id}/revert`, {
                method: 'POST',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { reason: 'Account cleared, restore legacy access' },
            }),
            { params: Promise.resolve({ id: suspLogs.logs[0].id }) }
        );
        expect(revertSusp.status).toBe(200);
        const subCheck = await pg.query(`SELECT id FROM subscriptions WHERE cafe_slug = 'legacy-brew'`);
        expect(subCheck.rows).toHaveLength(0);
    });

    it('rejects revert with 409 when newer changes modified the state (optimistic concurrency guard)', async () => {
        await superPatchSubscription(
            makeReq('http://localhost:3000/api/superadmin/cafes/chai-point/subscription', {
                method: 'PATCH',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { action: 'update_qr_quota', extraQrQuota: 10, reason: 'First quota increase' },
            }),
            { params: Promise.resolve({ slug: 'chai-point' }) }
        );
        await superPatchSubscription(
            makeReq('http://localhost:3000/api/superadmin/cafes/chai-point/subscription', {
                method: 'PATCH',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { action: 'update_qr_quota', extraQrQuota: 25, reason: 'Second quota increase' },
            }),
            { params: Promise.resolve({ slug: 'chai-point' }) }
        );

        const logsData = await (
            await superGetGlobalLogs(
                makeReq('http://localhost:3000/api/superadmin/logs?cafe_slug=chai-point&action=platform_update_qr_quota', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                })
            )
        ).json();
        const latestLog = logsData.logs[0]; // 10 -> 25
        const olderLog = logsData.logs[1]; // 0 -> 10

        const staleRevertRes = await superRevertLog(
            makeReq(`http://localhost:3000/api/superadmin/logs/${olderLog.id}/revert`, {
                method: 'POST',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { reason: 'Try reverting stale log entry' },
            }),
            { params: Promise.resolve({ id: olderLog.id }) }
        );
        expect(staleRevertRes.status).toBe(409);

        // State must remain 25 untouched
        const quotaRow = await pg.query(`SELECT extra_qr_quota FROM cafes WHERE slug = 'chai-point'`);
        expect(quotaRow.rows[0].extra_qr_quota).toBe(25);

        // Reverting the latest log (25 -> 10) still succeeds
        const latestRevertRes = await superRevertLog(
            makeReq(`http://localhost:3000/api/superadmin/logs/${latestLog.id}/revert`, {
                method: 'POST',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { reason: 'Revert latest increase back to 10' },
            }),
            { params: Promise.resolve({ id: latestLog.id }) }
        );
        expect(latestRevertRes.status).toBe(200);
        const quotaAfterLatestRevert = await pg.query(`SELECT extra_qr_quota FROM cafes WHERE slug = 'chai-point'`);
        expect(quotaAfterLatestRevert.rows[0].extra_qr_quota).toBe(10);
    });

    it('prevents double revert sequentially and under parallel concurrent revert requests', async () => {
        await superPatchSubscription(
            makeReq('http://localhost:3000/api/superadmin/cafes/chai-point/subscription', {
                method: 'PATCH',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { action: 'update_qr_quota', extraQrQuota: 8, reason: 'Add 8 tables' },
            }),
            { params: Promise.resolve({ slug: 'chai-point' }) }
        );
        const logsData = await (
            await superGetGlobalLogs(
                makeReq('http://localhost:3000/api/superadmin/logs?cafe_slug=chai-point&action=platform_update_qr_quota', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                })
            )
        ).json();
        const targetId = logsData.logs[0].id;

        // Fire 10 parallel reverts concurrently against the same log entry
        const raceResults = await Promise.all(
            Array.from({ length: 10 }, (_, idx) =>
                superRevertLog(
                    makeReq(`http://localhost:3000/api/superadmin/logs/${targetId}/revert`, {
                        method: 'POST',
                        cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                        body: { reason: `Concurrent revert attempt #${idx}` },
                    }),
                    { params: Promise.resolve({ id: targetId }) }
                )
            )
        );

        expect(raceResults.filter((r) => r.status === 200)).toHaveLength(1);
        expect(raceResults.filter((r) => r.status === 409)).toHaveLength(9);

        const revertRows = await pg.query(
            `SELECT id FROM platform_audit_logs WHERE reverts_log_id = $1`,
            [targetId]
        );
        expect(revertRows.rows).toHaveLength(1);

        // Sequential repeat also gets 409
        const repeatRes = await superRevertLog(
            makeReq(`http://localhost:3000/api/superadmin/logs/${targetId}/revert`, {
                method: 'POST',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { reason: 'Second revert attempt' },
            }),
            { params: Promise.resolve({ id: targetId }) }
        );
        expect(repeatRes.status).toBe(409);
    });

    it('rejects non-reversible actions and missing/short reasons with 400', async () => {
        // Non-reversible event: create cafe user + superadmin login log
        const userRes = await superCreateUser(
            makeReq('http://localhost:3000/api/superadmin/cafes/chai-point/users', {
                method: 'POST',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: {
                    name: 'Manager Test',
                    username: 'mgr1c',
                    email: 'mgr1c@chaipoint.in',
                    role: 'manager',
                    password: 'Manager1CPass@2026!',
                    reason: 'Create manager for test',
                },
            }),
            { params: Promise.resolve({ slug: 'chai-point' }) }
        );
        expect(userRes.status).toBe(201);

        const logsData = await (
            await superGetGlobalLogs(
                makeReq('http://localhost:3000/api/superadmin/logs', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                })
            )
        ).json();
        const userLog = logsData.logs.find((l) => l.action === 'platform_create_cafe_user');
        expect(userLog).toBeTruthy();
        expect(userLog.is_reversible).toBe(false);

        const badRevert = await superRevertLog(
            makeReq(`http://localhost:3000/api/superadmin/logs/${userLog.id}/revert`, {
                method: 'POST',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { reason: 'Should be rejected' },
            }),
            { params: Promise.resolve({ id: userLog.id }) }
        );
        expect(badRevert.status).toBe(400);

        // Create a reversible log and verify short/empty reason fails with 400
        await superPatchSubscription(
            makeReq('http://localhost:3000/api/superadmin/cafes/chai-point/subscription', {
                method: 'PATCH',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { action: 'update_qr_quota', extraQrQuota: 5, reason: 'Add 5 tables' },
            }),
            { params: Promise.resolve({ slug: 'chai-point' }) }
        );
        const quotaLogs = await (
            await superGetGlobalLogs(
                makeReq('http://localhost:3000/api/superadmin/logs?action=platform_update_qr_quota', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                })
            )
        ).json();
        const qLog = quotaLogs.logs[0];

        const missingReasonRes = await superRevertLog(
            makeReq(`http://localhost:3000/api/superadmin/logs/${qLog.id}/revert`, {
                method: 'POST',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { reason: '  ' },
            }),
            { params: Promise.resolve({ id: qLog.id }) }
        );
        expect(missingReasonRes.status).toBe(400);

        // Revert validly, then confirm reverting the 'revert' row itself gives 400
        const okRev = await superRevertLog(
            makeReq(`http://localhost:3000/api/superadmin/logs/${qLog.id}/revert`, {
                method: 'POST',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { reason: 'Undo 5 tables' },
            }),
            { params: Promise.resolve({ id: qLog.id }) }
        );
        expect(okRev.status).toBe(200);
        const okRevJson = await okRev.json();

        const revOfRevRes = await superRevertLog(
            makeReq(`http://localhost:3000/api/superadmin/logs/${okRevJson.revertLogId}/revert`, {
                method: 'POST',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { reason: 'Try reverting a revert row' },
            }),
            { params: Promise.resolve({ id: okRevJson.revertLogId }) }
        );
        expect(revOfRevRes.status).toBe(400);
    });

    it('enforces auth (rejects unauthenticated and pre-2FA tokens), CSRF origin check, and migration 014 append-only trigger', async () => {
        const pendingToken = signPlatformPending2faToken({ id: adminId, email: ADMIN_EMAIL });
        const fakeId = crypto.randomUUID();

        for (const fnCall of [
            () => superGetGlobalLogs(makeReq('http://localhost:3000/api/superadmin/logs', { method: 'GET' })),
            () => superDashboard(makeReq('http://localhost:3000/api/superadmin/dashboard', { method: 'GET' })),
            () =>
                superRevertLog(
                    makeReq(`http://localhost:3000/api/superadmin/logs/${fakeId}/revert`, {
                        method: 'POST',
                        body: { reason: 'No session' },
                    }),
                    { params: Promise.resolve({ id: fakeId }) }
                ),
            () =>
                superGetGlobalLogs(
                    makeReq('http://localhost:3000/api/superadmin/logs', {
                        method: 'GET',
                        cookie: `${PLATFORM_COOKIE_NAME}=${pendingToken}`,
                    })
                ),
            () =>
                superDashboard(
                    makeReq('http://localhost:3000/api/superadmin/dashboard', {
                        method: 'GET',
                        cookie: `${PLATFORM_COOKIE_NAME}=${pendingToken}`,
                    })
                ),
            () =>
                superRevertLog(
                    makeReq(`http://localhost:3000/api/superadmin/logs/${fakeId}/revert`, {
                        method: 'POST',
                        cookie: `${PLATFORM_COOKIE_NAME}=${pendingToken}`,
                        body: { reason: 'Pending 2FA token only' },
                    }),
                    { params: Promise.resolve({ id: fakeId }) }
                ),
        ]) {
            const res = await fnCall();
            expect(res.status).toBe(401);
        }

        // Cross-origin POST blocked with 403
        const csrfRes = await superRevertLog(
            makeReq(`http://localhost:3000/api/superadmin/logs/${fakeId}/revert`, {
                method: 'POST',
                origin: 'https://evil.example',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                body: { reason: 'Cross origin attack' },
            }),
            { params: Promise.resolve({ id: fakeId }) }
        );
        expect(csrfRes.status).toBe(403);

        // Migration 014 immutability trigger rejects direct UPDATE and DELETE on platform_audit_logs
        const anyLog = await pg.query(`SELECT id FROM platform_audit_logs LIMIT 1`);
        expect(anyLog.rows.length).toBeGreaterThan(0);
        await expect(
            pg.query(`UPDATE platform_audit_logs SET details = 'tampered' WHERE id = $1`, [anyLog.rows[0].id])
        ).rejects.toThrow(/append-only|immutable/i);
        await expect(
            pg.query(`DELETE FROM platform_audit_logs WHERE id = $1`, [anyLog.rows[0].id])
        ).rejects.toThrow(/append-only|immutable/i);
    });

    it('computes accurate IST dashboard KPIs, alerts, and filters global audit logs properly', async () => {
        const hash = bcrypt.hashSync(CAFE_PASS, 4);
        // Add 4 more cafes so we have:
        // - chai-point (we'll put active starter sub)
        // - legacy-brew (no subscription row -> legacy)
        // - pastdue-cafe (past_due)
        // - suspended-cafe (suspended)
        // - trial-soon (trialing expiring in 2 days -> alert)
        // - trial-later (trialing expiring in 6 days -> no alert)
        await pg.query(
            `INSERT INTO cafes (id, slug, name, password, owner_email, token_version) VALUES
                ('c-pd', 'pastdue-cafe', 'Past Due Cafe', $1, 'pd@example.in', 1),
                ('c-susp', 'suspended-cafe', 'Suspended Cafe', $1, 'susp@example.in', 1),
                ('c-tsoon', 'trial-soon', 'Trial Soon Cafe', $1, 'tsoon@example.in', 1),
                ('c-tlat', 'trial-later', 'Trial Later Cafe', $1, 'tlat@example.in', 1)`,
            [hash]
        );

        const inTwoDays = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
        const inSixDays = new Date(Date.now() + 6 * 24 * 60 * 60 * 1000).toISOString();

        await pg.query(
            `INSERT INTO subscriptions (id, cafe_slug, plan_code, status, trial_ends_at) VALUES
                ($1, 'chai-point', 'starter', 'active', NULL),
                ($2, 'pastdue-cafe', 'growth', 'past_due', NULL),
                ($3, 'suspended-cafe', 'starter', 'suspended', NULL),
                ($4, 'trial-soon', 'starter', 'trialing', $6),
                ($5, 'trial-later', 'starter', 'trialing', $7)`,
            [
                crypto.randomUUID(),
                crypto.randomUUID(),
                crypto.randomUUID(),
                crypto.randomUUID(),
                crypto.randomUUID(),
                inTwoDays,
                inSixDays,
            ]
        );

        // Create orders:
        // - Today IST paid: 250.50 + 149.50 = 40000 paise (2 orders)
        // - Today IST pending: 99.00 (1 order -> counted in today_orders_count, NOT paid revenue)
        // - 3 days ago paid: 500.00 (excluded from today_orders_count & today_paid_revenue_paise)
        await pg.query(
            `INSERT INTO orders (id, cafe_id, table_id, items, total_amount, payment_status, status, created_at) VALUES
                ('o1', 'chai-point', 'T1', '[]', 250.50, 'paid', 'completed', NOW()),
                ('o2', 'legacy-brew', 'T2', '[]', 149.50, 'paid', 'completed', NOW()),
                ('o3', 'chai-point', 'T3', '[]', 99.00, 'pending', 'pending', NOW()),
                ('o4', 'chai-point', 'T1', '[]', 500.00, 'paid', 'completed', NOW() - INTERVAL '3 days')`
        );

        const dashRes = await superDashboard(
            makeReq('http://localhost:3000/api/superadmin/dashboard', {
                method: 'GET',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
            })
        );
        expect(dashRes.status).toBe(200);
        const dash = await dashRes.json();

        expect(dash.cafeCounts).toMatchObject({
            total: 6,
            active: 1,
            legacy: 1,
            trialing: 2,
            past_due: 1,
            suspended: 1,
        });
        expect(dash.today_orders_count).toBe(3);
        expect(dash.today_paid_revenue_paise).toBe(40000);

        expect(dash.alerts.pastDueCafes.map((c) => c.slug)).toEqual(['pastdue-cafe']);
        expect(dash.alerts.expiringTrialCafes.map((c) => c.slug)).toEqual(['trial-soon']);
        expect(Array.isArray(dash.recentActivity)).toBe(true);
        expect(dash.recentActivity.length).toBeGreaterThanOrEqual(2); // 2 admin logins in beforeEach

        // Test /api/superadmin/logs filters (actor_email, cafe_slug, action, date range)
        await superPatchSubscription(
            makeReq('http://localhost:3000/api/superadmin/cafes/chai-point/subscription', {
                method: 'PATCH',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken2}`,
                body: { action: 'update_qr_quota', extraQrQuota: 3, reason: 'Filter test quota' },
            }),
            { params: Promise.resolve({ slug: 'chai-point' }) }
        );

        const byActorAndCafe = await (
            await superGetGlobalLogs(
                makeReq(
                    `http://localhost:3000/api/superadmin/logs?cafe_slug=chai-point&actor_email=${encodeURIComponent(ADMIN_EMAIL_2)}&action=platform_update_qr_quota`,
                    {
                        method: 'GET',
                        cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
                    }
                )
            )
        ).json();
        expect(byActorAndCafe.logs).toHaveLength(1);
        expect(byActorAndCafe.logs[0].adminEmail).toBe(ADMIN_EMAIL_2);

        const todayIstDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
        const byDateRes = await superGetGlobalLogs(
            makeReq(`http://localhost:3000/api/superadmin/logs?from=${todayIstDate}&to=${todayIstDate}`, {
                method: 'GET',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
            })
        );
        expect(byDateRes.status).toBe(200);
        const byDateData = await byDateRes.json();
        expect(byDateData.totalCount).toBeGreaterThanOrEqual(3);

        const badDateRes = await superGetGlobalLogs(
            makeReq('http://localhost:3000/api/superadmin/logs?from=not-a-date', {
                method: 'GET',
                cookie: `${PLATFORM_COOKIE_NAME}=${adminToken}`,
            })
        );
        expect(badDateRes.status).toBe(400);
    });
});
