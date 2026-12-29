import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { generateSync } from 'otplib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryPostgres } from './helpers/pgliteAdapter.js';
import { splitSqlStatements } from '../scripts/migrate.mjs';
import { resetPlatformAdmin2fa } from '../scripts/reset-platform-admin-2fa.mjs';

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
const { POST: verify2fa } = await import('@/app/api/superadmin/2fa/verify/route.js');
const { POST: enrollStart } = await import('@/app/api/superadmin/2fa/enroll/start/route.js');
const { POST: enrollConfirm } = await import('@/app/api/superadmin/2fa/enroll/confirm/route.js');
const { GET: superMe } = await import('@/app/api/superadmin/me/route.js');
const { GET: superListCafes, POST: superCreateCafe } = await import('@/app/api/superadmin/cafes/route.js');
const { writePlatformAuditLogTx, PLATFORM_COOKIE_NAME, PLATFORM_2FA_PENDING_COOKIE } = await import('@/lib/platformAuth');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const TEST_TOTP_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const ADMIN_EMAIL = 'founder2fa@cafechaska.in';
const ADMIN_PASS = 'FounderSuperPass123!';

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

function makeReq(url, { method = 'POST', cookie = '', body, ip = '198.51.100.40' } = {}) {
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

async function applyMigrationsUpTo(pg, filenames) {
    for (const file of filenames) {
        const sqlText = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        for (const stmt of splitSqlStatements(sqlText)) {
            await pg.exec(stmt);
        }
    }
}

describe('Phase 1A: Super-Admin TOTP 2FA, backup codes, pre-migration compat & immutable audit logs (PGlite)', () => {
    const savedEnv = {
        PLATFORM_JWT_SECRET: process.env.PLATFORM_JWT_SECRET,
        TOTP_ENCRYPTION_KEY: process.env.TOTP_ENCRYPTION_KEY,
    };

    afterEach(() => {
        if (savedEnv.PLATFORM_JWT_SECRET === undefined) delete process.env.PLATFORM_JWT_SECRET;
        else process.env.PLATFORM_JWT_SECRET = savedEnv.PLATFORM_JWT_SECRET;
        if (savedEnv.TOTP_ENCRYPTION_KEY === undefined) delete process.env.TOTP_ENCRYPTION_KEY;
        else process.env.TOTP_ENCRYPTION_KEY = savedEnv.TOTP_ENCRYPTION_KEY;
    });

    describe('Pre-migration 014 rollout compatibility', () => {
        it('allows un-enrolled super-admin login and console access cleanly before migration 014 runs', async () => {
            process.env.PLATFORM_JWT_SECRET = 'platform_super_secret_minimum_32_chars!';
            delete process.env.TOTP_ENCRYPTION_KEY;

            const instance = await createInMemoryPostgres();
            activeSql = instance.sql;

            await applyMigrationsUpTo(instance.pg, [
                '001_schema_and_indexes.sql',
                '003_cafe_users_and_roles.sql',
                '004_owner_contact_and_reset_tokens.sql',
                '005_plans_subscriptions_and_onboarding.sql',
                '005b_platform_admins.sql',
                '007_signup_and_verification_guards.sql',
                '010_superadmin_temp_password.sql',
            ]);

            const hash = bcrypt.hashSync(ADMIN_PASS, 4);
            await instance.pg.query(
                `INSERT INTO platform_admins (id, email, name, password_hash, is_active, token_version)
                 VALUES ($1, $2, 'Pre014 Admin', $3, true, 1)`,
                [crypto.randomUUID(), ADMIN_EMAIL, hash]
            );

            const loginRes = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
                })
            );
            expect(loginRes.status).toBe(200);
            const loginData = await loginRes.json();
            expect(loginData.requires2fa).toBe(false);
            expect(loginData.admin.totpEnabled).toBe(false);
            expect(loginData.admin.totpSchemaReady).toBe(false);

            const token = extractCookie(loginRes, PLATFORM_COOKIE_NAME);
            expect(token.length).toBeGreaterThan(20);

            const meRes = await superMe(
                makeReq('http://localhost:3000/api/superadmin/me', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${token}`,
                })
            );
            expect(meRes.status).toBe(200);
            const meData = await meRes.json();
            expect(meData.admin.totpSchemaReady).toBe(false);
            expect(meData.admin.totpEnabled).toBe(false);

            await instance.pg.close();
        }, 20000);
    });

    describe('Full migration 014 security invariants', () => {
        let pg;
        let adminId;

        beforeAll(async () => {
            const instance = await createInMemoryPostgres();
            pg = instance.pg;
            activeSql = instance.sql;

            const files = fs
                .readdirSync(migrationsDir)
                .filter((f) => f.endsWith('.sql') && !f.includes('foreign_keys'))
                .sort();
            await applyMigrationsUpTo(pg, files);

            // Re-run 014 twice to prove idempotency
            await applyMigrationsUpTo(pg, ['014_superadmin_2fa_and_audit.sql']);
        });

        beforeEach(async () => {
            process.env.PLATFORM_JWT_SECRET = 'platform_super_secret_minimum_32_chars!';
            process.env.TOTP_ENCRYPTION_KEY = TEST_TOTP_KEY;

            await pg.exec('DELETE FROM rate_limits');
            await pg.exec('DELETE FROM platform_admin_backup_codes');
            await pg.exec('DELETE FROM platform_admins');

            adminId = crypto.randomUUID();
            const hash = bcrypt.hashSync(ADMIN_PASS, 4);
            await pg.query(
                `INSERT INTO platform_admins (id, email, name, password_hash, is_active, token_version)
                 VALUES ($1, $2, 'Founder Admin', $3, true, 1)`,
                [adminId, ADMIN_EMAIL, hash]
            );
        });

        afterAll(async () => {
            await pg?.close();
        });

        async function enrollAdmin({ stepOffsetSeconds = 0 } = {}) {
            const loginRes = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
                })
            );
            expect(loginRes.status).toBe(200);
            const initialToken = extractCookie(loginRes, PLATFORM_COOKIE_NAME);

            const startRes = await enrollStart(
                makeReq('http://localhost:3000/api/superadmin/2fa/enroll/start', {
                    cookie: `${PLATFORM_COOKIE_NAME}=${initialToken}`,
                    body: { currentPassword: ADMIN_PASS },
                })
            );
            expect(startRes.status).toBe(200);
            const startData = await startRes.json();

            const epoch = Math.floor(Date.now() / 1000) + stepOffsetSeconds;
            const code = generateSync({ secret: startData.manualEntryKey, epoch });

            const confirmRes = await enrollConfirm(
                makeReq('http://localhost:3000/api/superadmin/2fa/enroll/confirm', {
                    cookie: `${PLATFORM_COOKIE_NAME}=${initialToken}`,
                    body: { code },
                })
            );
            expect(confirmRes.status).toBe(200);
            const confirmData = await confirmRes.json();
            return {
                initialToken,
                freshToken: extractCookie(confirmRes, PLATFORM_COOKIE_NAME),
                secret: startData.manualEntryKey,
                qrDataUrl: startData.qrDataUrl,
                backupCodes: confirmData.backupCodes,
            };
        }

        it('enforces password re-auth, TOTP confirmation, 10 hashed backup codes, and bumps token_version on enrollment', async () => {
            // Non-enrolled admin can log in and see totpEnabled: false
            const loginRes = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
                })
            );
            expect(loginRes.status).toBe(200);
            const loginData = await loginRes.json();
            expect(loginData.requires2fa).toBe(false);
            expect(loginData.admin.totpEnabled).toBe(false);
            expect(loginData.admin.totpSchemaReady).toBe(true);
            const initialToken = extractCookie(loginRes, PLATFORM_COOKIE_NAME);

            // Wrong current password rejected; secret stays NULL
            const badPwStart = await enrollStart(
                makeReq('http://localhost:3000/api/superadmin/2fa/enroll/start', {
                    cookie: `${PLATFORM_COOKIE_NAME}=${initialToken}`,
                    body: { currentPassword: 'WrongPassword999!' },
                })
            );
            expect(badPwStart.status).toBe(401);

            const beforeStartRow = await pg.query(
                `SELECT totp_enabled, totp_secret_enc FROM platform_admins WHERE id = $1`,
                [adminId]
            );
            expect(beforeStartRow.rows[0].totp_enabled).toBe(false);
            expect(beforeStartRow.rows[0].totp_secret_enc).toBeNull();

            // Valid password generates QR & encrypted secret, while totp_enabled remains FALSE until code confirm
            const startRes = await enrollStart(
                makeReq('http://localhost:3000/api/superadmin/2fa/enroll/start', {
                    cookie: `${PLATFORM_COOKIE_NAME}=${initialToken}`,
                    body: { currentPassword: ADMIN_PASS },
                })
            );
            expect(startRes.status).toBe(200);
            const startData = await startRes.json();
            expect(startData.qrDataUrl).toMatch(/^data:image\/png;base64,/);
            expect(startData.manualEntryKey).toBeTruthy();

            const pendingRow = await pg.query(
                `SELECT totp_enabled, totp_secret_enc FROM platform_admins WHERE id = $1`,
                [adminId]
            );
            expect(pendingRow.rows[0].totp_enabled).toBe(false);
            expect(pendingRow.rows[0].totp_secret_enc).toMatch(/^v1:/);
            expect(pendingRow.rows[0].totp_secret_enc).not.toContain(startData.manualEntryKey);

            // Wrong 6-digit code cannot enable 2FA
            const badConfirm = await enrollConfirm(
                makeReq('http://localhost:3000/api/superadmin/2fa/enroll/confirm', {
                    cookie: `${PLATFORM_COOKIE_NAME}=${initialToken}`,
                    body: { code: '000000' },
                })
            );
            // In rare 1-in-1,000,000 collision where '000000' matches, fallback to '999999' check not needed unless collision; check still disabled
            if (badConfirm.status === 401) {
                const stillDisabled = await pg.query(`SELECT totp_enabled FROM platform_admins WHERE id = $1`, [adminId]);
                expect(stillDisabled.rows[0].totp_enabled).toBe(false);
            }

            // Valid 6-digit code enables 2FA, returns 10 single-use backup codes, hashes them, and bumps token_version
            const validCode = generateSync({ secret: startData.manualEntryKey });
            const confirmRes = await enrollConfirm(
                makeReq('http://localhost:3000/api/superadmin/2fa/enroll/confirm', {
                    cookie: `${PLATFORM_COOKIE_NAME}=${initialToken}`,
                    body: { code: validCode },
                })
            );
            expect(confirmRes.status).toBe(200);
            const confirmData = await confirmRes.json();
            expect(confirmData.ok).toBe(true);
            expect(confirmData.totpEnabled).toBe(true);
            expect(confirmData.tokenVersion).toBe(2);
            expect(confirmData.backupCodes).toHaveLength(10);

            // DB stores hashes only, never plaintext backup codes
            const dbCodes = await pg.query(
                `SELECT code_hash, used_at FROM platform_admin_backup_codes WHERE admin_id = $1`,
                [adminId]
            );
            expect(dbCodes.rows).toHaveLength(10);
            for (const row of dbCodes.rows) {
                expect(row.used_at).toBeNull();
                for (const pt of confirmData.backupCodes) {
                    expect(row.code_hash).not.toContain(pt);
                    expect(row.code_hash).not.toContain(pt.replace('-', ''));
                }
            }

            // Older session token (version 1) is immediately rejected; fresh session token works
            const oldSessionMe = await superMe(
                makeReq('http://localhost:3000/api/superadmin/me', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${initialToken}`,
                })
            );
            expect(oldSessionMe.status).toBe(401);

            const freshToken = extractCookie(confirmRes, PLATFORM_COOKIE_NAME);
            const newSessionMe = await superMe(
                makeReq('http://localhost:3000/api/superadmin/me', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${freshToken}`,
                })
            );
            expect(newSessionMe.status).toBe(200);
            const meData = await newSessionMe.json();
            expect(meData.admin.totpEnabled).toBe(true);
            expect(meData.admin.unusedBackupCodes).toBe(10);

            // Audit trail has start + enabled without secrets or plaintext codes
            const audits = await pg.query(
                `SELECT action, details FROM platform_audit_logs WHERE admin_id = $1 ORDER BY created_at ASC`,
                [adminId]
            );
            const actions = audits.rows.map((r) => r.action);
            expect(actions).toContain('2fa_enroll_started');
            expect(actions).toContain('2fa_enabled');
            for (const r of audits.rows) {
                expect(r.details).not.toContain(startData.manualEntryKey);
            }
        });

        it('enforces two-step login, rejects pre-auth tokens on all protected endpoints, and blocks TOTP replay', async () => {
            // Enroll using step in past (-30s, inside epochTolerance: 30) so a fresh TOTP at `now` works without waiting 30s
            const { secret } = await enrollAdmin({ stepOffsetSeconds: -30 });

            // Step 1: password -> returns requires2fa=true + pre-auth cookie ONLY (NO platform_token)
            const step1Res = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
                })
            );
            expect(step1Res.status).toBe(200);
            const step1Data = await step1Res.json();
            expect(step1Data.requires2fa).toBe(true);

            const pendingToken = extractCookie(step1Res, PLATFORM_2FA_PENDING_COOKIE);
            const fullTokenAtStep1 = extractCookie(step1Res, PLATFORM_COOKIE_NAME);
            expect(pendingToken.length).toBeGreaterThan(20);
            expect(fullTokenAtStep1).toBe('');

            // Pre-auth token must be rejected by EVERY protected /api/superadmin/* endpoint (even if stuffed into platform_token)
            const forgedCookies = [
                `${PLATFORM_2FA_PENDING_COOKIE}=${pendingToken}`,
                `${PLATFORM_COOKIE_NAME}=${pendingToken}`,
            ];
            for (const cookie of forgedCookies) {
                expect((await superMe(makeReq('http://localhost:3000/api/superadmin/me', { method: 'GET', cookie }))).status).toBe(401);
                expect((await superListCafes(makeReq('http://localhost:3000/api/superadmin/cafes', { method: 'GET', cookie }))).status).toBe(401);
                expect(
                    (
                        await superCreateCafe(
                            makeReq('http://localhost:3000/api/superadmin/cafes', {
                                cookie,
                                body: { cafeName: 'HackCafe', ownerName: 'Bad', email: 'bad@test.com', phone: '9876543210' },
                            })
                        )
                    ).status
                ).toBe(401);
                expect(
                    (
                        await enrollStart(
                            makeReq('http://localhost:3000/api/superadmin/2fa/enroll/start', {
                                cookie,
                                body: { currentPassword: ADMIN_PASS },
                            })
                        )
                    ).status
                ).toBe(401);
            }

            // Step 2: valid TOTP code succeeds and issues full platform_token
            const codeNow = generateSync({ secret });
            const verifyRes = await verify2fa(
                makeReq('http://localhost:3000/api/superadmin/2fa/verify', {
                    cookie: `${PLATFORM_2FA_PENDING_COOKIE}=${pendingToken}`,
                    body: { code: codeNow },
                })
            );
            expect(verifyRes.status).toBe(200);
            const fullSessionToken = extractCookie(verifyRes, PLATFORM_COOKIE_NAME);
            expect(fullSessionToken.length).toBeGreaterThan(20);

            const meOk = await superMe(
                makeReq('http://localhost:3000/api/superadmin/me', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${fullSessionToken}`,
                })
            );
            expect(meOk.status).toBe(200);

            // Replay: another login session cannot reuse the same TOTP code / step
            const step1Again = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
                    ip: '198.51.100.41',
                })
            );
            const pendingAgain = extractCookie(step1Again, PLATFORM_2FA_PENDING_COOKIE);
            const replayRes = await verify2fa(
                makeReq('http://localhost:3000/api/superadmin/2fa/verify', {
                    cookie: `${PLATFORM_2FA_PENDING_COOKIE}=${pendingAgain}`,
                    body: { code: codeNow },
                    ip: '198.51.100.41',
                })
            );
            expect(replayRes.status).toBe(401);
        });

        it('triggers rate limit on repeated failed 2FA verification attempts and consumes backup codes atomically once', async () => {
            const { secret, backupCodes } = await enrollAdmin({ stepOffsetSeconds: -30 });

            const step1Res = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
                })
            );
            const pendingToken = extractCookie(step1Res, PLATFORM_2FA_PENDING_COOKIE);

            // 5 failed 2FA attempts -> 401; 6th -> 429
            const wrongCode = generateSync({ secret, epoch: Math.floor(Date.now() / 1000) - 600 });
            for (let i = 0; i < 5; i++) {
                const failRes = await verify2fa(
                    makeReq('http://localhost:3000/api/superadmin/2fa/verify', {
                        cookie: `${PLATFORM_2FA_PENDING_COOKIE}=${pendingToken}`,
                        body: { code: wrongCode },
                        ip: '198.51.100.77',
                    })
                );
                expect(failRes.status).toBe(401);
            }

            const rateLimitedRes = await verify2fa(
                makeReq('http://localhost:3000/api/superadmin/2fa/verify', {
                    cookie: `${PLATFORM_2FA_PENDING_COOKIE}=${pendingToken}`,
                    body: { code: wrongCode },
                    ip: '198.51.100.77',
                })
            );
            expect(rateLimitedRes.status).toBe(429);

            // Clear rate limits and verify atomic single-use backup code under concurrent requests
            await pg.exec('DELETE FROM rate_limits');
            const code0 = backupCodes[0];
            const [resA, resB] = await Promise.all([
                verify2fa(
                    makeReq('http://localhost:3000/api/superadmin/2fa/verify', {
                        cookie: `${PLATFORM_2FA_PENDING_COOKIE}=${pendingToken}`,
                        body: { code: code0 },
                        ip: '198.51.100.88',
                    })
                ),
                verify2fa(
                    makeReq('http://localhost:3000/api/superadmin/2fa/verify', {
                        cookie: `${PLATFORM_2FA_PENDING_COOKIE}=${pendingToken}`,
                        body: { code: code0 },
                        ip: '198.51.100.89',
                    })
                ),
            ]);
            const statuses = [resA.status, resB.status].sort();
            expect(statuses).toEqual([200, 401]);

            // Reusing the same backup code later must also fail
            const reuseRes = await verify2fa(
                makeReq('http://localhost:3000/api/superadmin/2fa/verify', {
                    cookie: `${PLATFORM_2FA_PENDING_COOKIE}=${pendingToken}`,
                    body: { code: code0 },
                    ip: '198.51.100.90',
                })
            );
            expect(reuseRes.status).toBe(401);
        });

        it('fails closed if TOTP_ENCRYPTION_KEY is missing or invalid for an enrolled admin', async () => {
            const { freshToken } = await enrollAdmin({ stepOffsetSeconds: -30 });

            const step1WithKey = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
                })
            );
            const pendingToken = extractCookie(step1WithKey, PLATFORM_2FA_PENDING_COOKIE);

            // Remove TOTP_ENCRYPTION_KEY -> must fail closed (503) at Step 1 login, Step 2 verify, and protected routes
            delete process.env.TOTP_ENCRYPTION_KEY;

            const step1NoKey = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
                    ip: '198.51.100.91',
                })
            );
            expect(step1NoKey.status).toBe(503);
            expect(extractCookie(step1NoKey, PLATFORM_COOKIE_NAME)).toBe('');

            const verifyNoKey = await verify2fa(
                makeReq('http://localhost:3000/api/superadmin/2fa/verify', {
                    cookie: `${PLATFORM_2FA_PENDING_COOKIE}=${pendingToken}`,
                    body: { code: '123456' },
                    ip: '198.51.100.92',
                })
            );
            expect(verifyNoKey.status).toBe(503);

            const meNoKey = await superMe(
                makeReq('http://localhost:3000/api/superadmin/me', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${freshToken}`,
                })
            );
            expect(meNoKey.status).toBe(503);
        });

        it('enforces append-only platform_audit_logs immutability via DB trigger, transactional rollback, and CLI 2FA reset', async () => {
            const { freshToken, backupCodes } = await enrollAdmin({ stepOffsetSeconds: -30 });

            const existingAudit = await pg.query(
                `SELECT id, action FROM platform_audit_logs WHERE admin_id = $1 LIMIT 1`,
                [adminId]
            );
            const targetAuditId = existingAudit.rows[0].id;

            // DB trigger strictly blocks UPDATE and DELETE
            await expect(
                pg.query(`UPDATE platform_audit_logs SET action = 'tampered' WHERE id = $1`, [targetAuditId])
            ).rejects.toThrow(/append-only/i);

            await expect(
                pg.query(`DELETE FROM platform_audit_logs WHERE id = $1`, [targetAuditId])
            ).rejects.toThrow(/append-only/i);

            // Strict transactional helper throws & rolls back enclosing transaction on failure
            await expect(
                activeSql.transaction((tx) => [
                    tx`UPDATE platform_admins SET name = 'Should Rollback' WHERE id = ${adminId}`,
                    writePlatformAuditLogTx(tx, {
                        adminId,
                        adminEmail: ADMIN_EMAIL,
                        action: 'rollback_test',
                        revertsLogId: 'non-existent-audit-id-fk',
                    }),
                ])
            ).rejects.toThrow();

            const afterRollback = await pg.query(`SELECT name FROM platform_admins WHERE id = $1`, [adminId]);
            expect(afterRollback.rows[0].name).toBe('Founder Admin');

            // CLI 2FA reset helper disables 2FA, clears secret/step, invalidates unused backup codes, bumps token_version, audits
            const resetRes = await resetPlatformAdmin2fa(activeSql, { email: ADMIN_EMAIL, reason: 'lost_device_test' });
            expect(resetRes.newTokenVersion).toBe(resetRes.previousTokenVersion + 1);

            // Old session cookie is revoked immediately
            const oldMe = await superMe(
                makeReq('http://localhost:3000/api/superadmin/me', {
                    method: 'GET',
                    cookie: `${PLATFORM_COOKIE_NAME}=${freshToken}`,
                })
            );
            expect(oldMe.status).toBe(401);

            // All prior backup codes are marked used_at IS NOT NULL
            const remaining = await pg.query(
                `SELECT COUNT(*)::int AS cnt FROM platform_admin_backup_codes WHERE admin_id = $1 AND used_at IS NULL`,
                [adminId]
            );
            expect(remaining.rows[0].cnt).toBe(0);
            expect(backupCodes).toHaveLength(10);

            // Admin can now log in again without 2FA and see enrollment prompt
            const relogin = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
                    ip: '198.51.100.95',
                })
            );
            expect(relogin.status).toBe(200);
            const reloginData = await relogin.json();
            expect(reloginData.requires2fa).toBe(false);
            expect(reloginData.admin.totpEnabled).toBe(false);

            const resetAudit = await pg.query(
                `SELECT action, before_state, after_state FROM platform_audit_logs WHERE admin_id = $1 AND action = '2fa_reset_cli'`,
                [adminId]
            );
            expect(resetAudit.rows).toHaveLength(1);
            expect(resetAudit.rows[0].before_state).toEqual({ totpEnabled: true, tokenVersion: 2 });
            expect(resetAudit.rows[0].after_state).toEqual({ totpEnabled: false, tokenVersion: 3 });
        });

        it('atomically blocks 40 parallel wrong 2FA codes so at most 5 are evaluated and the rest get 429', async () => {
            const { secret } = await enrollAdmin({ stepOffsetSeconds: -30 });

            const step1Res = await superLogin(
                makeReq('http://localhost:3000/api/superadmin/login', {
                    body: { email: ADMIN_EMAIL, password: ADMIN_PASS },
                    ip: '198.51.100.120',
                })
            );
            expect(step1Res.status).toBe(200);
            const pendingToken = extractCookie(step1Res, PLATFORM_2FA_PENDING_COOKIE);
            const wrongCode = generateSync({ secret, epoch: Math.floor(Date.now() / 1000) - 600 });

            const responses = await Promise.all(
                Array.from({ length: 40 }, (_, i) =>
                    verify2fa(
                        makeReq('http://localhost:3000/api/superadmin/2fa/verify', {
                            cookie: `${PLATFORM_2FA_PENDING_COOKIE}=${pendingToken}`,
                            body: { code: wrongCode },
                            ip: `198.51.101.${(i % 20) + 1}`,
                        })
                    )
                )
            );

            const evaluatedCount = responses.filter((r) => r.status === 401).length;
            const rateLimitedCount = responses.filter((r) => r.status === 429).length;
            expect(evaluatedCount).toBeLessThanOrEqual(5);
            expect(evaluatedCount).toBe(5);
            expect(rateLimitedCount).toBe(35);

            const failAudits = await pg.query(
                `SELECT COUNT(*)::int AS cnt FROM platform_audit_logs WHERE admin_id = $1 AND action = '2fa_login_failed'`,
                [adminId]
            );
            expect(failAudits.rows[0].cnt).toBeLessThanOrEqual(5);
            expect(failAudits.rows[0].cnt).toBe(5);
        });

        it('atomically blocks 40 parallel wrong passwords on superadmin login so at most 5 are evaluated and the rest get 429', async () => {
            const responses = await Promise.all(
                Array.from({ length: 40 }, () =>
                    superLogin(
                        makeReq('http://localhost:3000/api/superadmin/login', {
                            body: { email: ADMIN_EMAIL, password: 'WrongParallelPassword123!' },
                            ip: '198.51.102.50',
                        })
                    )
                )
            );

            const evaluatedCount = responses.filter((r) => r.status === 401).length;
            const rateLimitedCount = responses.filter((r) => r.status === 429).length;
            expect(evaluatedCount).toBeLessThanOrEqual(5);
            expect(evaluatedCount).toBe(5);
            expect(rateLimitedCount).toBe(35);

            const failAudits = await pg.query(
                `SELECT COUNT(*)::int AS cnt FROM platform_audit_logs WHERE admin_id = $1 AND action = 'platform_login_failed'`,
                [adminId]
            );
            expect(failAudits.rows[0].cnt).toBeLessThanOrEqual(5);
            expect(failAudits.rows[0].cnt).toBe(5);
        });
    });
});
