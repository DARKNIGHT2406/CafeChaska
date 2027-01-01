import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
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

const { setEmailProviderForTests, hashSecretToken } = await import('@/lib/emailProvider');
const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');
const { POST: changePasswordRoute } = await import('@/app/api/auth/change-password/route.js');
const { POST: requestCodeRoute } = await import('@/app/api/cafe/contact/request-code/route.js');
const { POST: verifyCodeRoute } = await import('@/app/api/cafe/contact/verify-code/route.js');
const { GET: getCafeSettingsRoute } = await import('@/app/api/cafe/settings/route.js');
const { POST: forgotPasswordRoute } = await import('@/app/api/auth/forgot-password/route.js');
const { POST: resetPasswordRoute } = await import('@/app/api/auth/reset-password/route.js');
const { GET: listOrders } = await import('@/app/api/orders/[cafeId]/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sql001 = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
const sql003 = fs.readFileSync(path.join(migrationsDir, '003_cafe_users_and_roles.sql'), 'utf8');
const sql004 = fs.readFileSync(path.join(migrationsDir, '004_owner_contact_and_reset_tokens.sql'), 'utf8');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'POST', token, body, ip = '198.51.100.88' } = {}) {
    const headers = new Headers({
        origin: 'http://localhost:3000',
        'x-forwarded-for': ip,
    });
    if (token) headers.set('cookie', `token=${token}`);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

describe('Phase 2: Owner email verification, forgot-password reset, anti-enumeration & rate limits (PGlite)', () => {
    let pg;
    let ownerToken;
    let sentEmails;

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        for (const stmt of splitSqlStatements(sql001)) await activeSql.query(stmt);
        const ownerHash = bcrypt.hashSync('OwnerInitialPass123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version)
            VALUES ('cafe-1', 'CAFE001', 'Cafe One', ${ownerHash}, 1)
        `;
        for (const stmt of splitSqlStatements(sql003)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql004)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql004)) await activeSql.query(stmt); // idempotent rerun

        // Also seed a staff user with an email to prove staff cannot reset via forgot-password
        const staffHash = bcrypt.hashSync('StaffPassword123!', 4);
        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, email, email_verified_at, password_hash, role)
            VALUES ('staff-1', 'CAFE001', 'Staff One', 'staff1', 'staff@cafe.test', NOW(), ${staffHash}, 'staff')
        `;

        const loginRes = await loginRoute(makeReq('http://localhost:3000/api/auth/login', {
            body: { cafeId: 'CAFE001', password: 'OwnerInitialPass123!' },
        }));
        ownerToken = extractCookieToken(loginRes);
    }, 30000);

    beforeEach(() => {
        sentEmails = [];
        setEmailProviderForTests(async (msg) => {
            sentEmails.push(msg);
            return { ok: true, provider: 'fake', status: 'sent', messageId: `msg-${sentEmails.length}` };
        });
    });

    afterAll(async () => {
        setEmailProviderForTests(null);
        if (pg) await pg.close();
    });

    it('gracefully skips sending without crashing when RESEND_API_KEY is missing', async () => {
        setEmailProviderForTests(null);
        const prevKey = process.env.RESEND_API_KEY;
        delete process.env.RESEND_API_KEY;
        try {
            const res = await requestCodeRoute(makeReq('http://localhost:3000/api/cafe/contact/request-code', {
                token: ownerToken,
                ip: '198.51.100.200',
                body: { email: 'owner-noconfig@cafe.test', phone: '+91 9876543210' },
            }));
            expect(res.status).toBe(200);
            const resJson = await res.json();
            expect(resJson.delivered).toBe(false);
            expect(resJson.errorCode).toBe('missing_config');
            const outbox = await activeSql`SELECT status, error_code FROM email_outbox ORDER BY created_at DESC LIMIT 1`;
            expect(outbox[0].status).toBe('skipped');
            expect(outbox[0].error_code).toBe('missing_config');

            // In production NODE_ENV, missing RESEND_API_KEY/MAIL_FROM fails cleanly with 503 (never 500)
            const prevNodeEnv = process.env.NODE_ENV;
            process.env.NODE_ENV = 'production';
            try {
                const prodRes = await requestCodeRoute(makeReq('http://localhost:3000/api/cafe/contact/request-code', {
                    token: ownerToken,
                    ip: '198.51.100.199',
                    body: { email: 'owner-noconfig@cafe.test', phone: '+91 9876543210' },
                }));
                expect(prodRes.status).toBe(503);
                const prodJson = await prodRes.json();
                expect(prodJson.errorCode).toBe('missing_config');
                expect(prodJson.message).toMatch(/RESEND_API_KEY|MAIL_FROM/i);
            } finally {
                process.env.NODE_ENV = prevNodeEnv;
            }
        } finally {
            if (prevKey !== undefined) process.env.RESEND_API_KEY = prevKey;
        }
    });

    it('verifies owner email via 6-digit code, blocks >5 failed attempts, and blocks reset until verified', async () => {
        // Expired verification code must be rejected with 400 when no active code exists
        await activeSql`
            INSERT INTO email_verification_codes (id, cafe_id, user_id, email, code_hash, attempts, expires_at)
            VALUES ('otp-exp-1', 'CAFE001', 'owner-CAFE001', 'owner@cafe.test', ${hashSecretToken('owner-CAFE001:owner@cafe.test:999999')}, 0, NOW() - INTERVAL '1 minute')
        `;
        const expiredOtpRes = await verifyCodeRoute(makeReq('http://localhost:3000/api/cafe/contact/verify-code', {
            token: ownerToken,
            ip: '198.51.100.209',
            body: { code: '999999' },
        }));
        expect(expiredOtpRes.status).toBe(400);

        // Request verification code
        const reqCodeRes = await requestCodeRoute(makeReq('http://localhost:3000/api/cafe/contact/request-code', {
            token: ownerToken,
            ip: '198.51.100.201',
            body: { email: 'owner@cafe.test', phone: '9876543210' },
        }));
        expect(reqCodeRes.status).toBe(200);
        expect(sentEmails).toHaveLength(1);
        const codeMatch = sentEmails[0].text.match(/\b(\d{6})\b/);
        expect(codeMatch).toBeTruthy();
        const realCode = codeMatch[1];

        // While unverified, forgot-password returns generic 200 and sends NO reset email
        const unverifiedForgot = await forgotPasswordRoute(makeReq('http://localhost:3000/api/auth/forgot-password', {
            ip: '198.51.100.202',
            body: { cafeId: 'CAFE001', email: 'owner@cafe.test' },
        }));
        const unknownForgot = await forgotPasswordRoute(makeReq('http://localhost:3000/api/auth/forgot-password', {
            ip: '198.51.100.203',
            body: { cafeId: 'UNKNOWN999', email: 'nobody@cafe.test' },
        }));
        const staffForgot = await forgotPasswordRoute(makeReq('http://localhost:3000/api/auth/forgot-password', {
            ip: '198.51.100.204',
            body: { cafeId: 'CAFE001', email: 'staff@cafe.test' },
        }));
        expect(unverifiedForgot.status).toBe(200);
        expect(unknownForgot.status).toBe(200);
        expect(staffForgot.status).toBe(200);
        const unknownBody = await unknownForgot.json();
        expect(await unverifiedForgot.json()).toEqual(unknownBody);
        expect(await staffForgot.json()).toEqual(unknownBody);
        expect(sentEmails).toHaveLength(1); // none sent!

        // 5 wrong verification codes lock out code brute forcing
        for (let i = 0; i < 5; i++) {
            const wrongVerify = await verifyCodeRoute(makeReq('http://localhost:3000/api/cafe/contact/verify-code', {
                token: ownerToken,
                ip: `198.51.101.${i + 1}`,
                body: { code: '000000' },
            }));
            expect(wrongVerify.status).toBe(400);
        }
        const sixthAttempt = await verifyCodeRoute(makeReq('http://localhost:3000/api/cafe/contact/verify-code', {
            token: ownerToken,
            ip: '198.51.101.99',
            body: { code: realCode },
        }));
        expect(sixthAttempt.status).toBe(429);

        const reqFresh = await requestCodeRoute(makeReq('http://localhost:3000/api/cafe/contact/request-code', {
            token: ownerToken,
            ip: '198.51.100.205',
            body: { email: 'owner@cafe.test', phone: '9876543210' },
        }));
        expect(reqFresh.status).toBe(200);
        const freshCode = sentEmails[1].text.match(/\b(\d{6})\b/)[1];

        const verifyOk = await verifyCodeRoute(makeReq('http://localhost:3000/api/cafe/contact/verify-code', {
            token: ownerToken,
            ip: '198.51.100.205',
            body: { code: freshCode },
        }));
        expect(verifyOk.status).toBe(200);

        // Settings endpoint immediately reflects user.emailVerified = true so the dashboard banner disappears
        const settingsAfterVerify = await getCafeSettingsRoute(makeReq('http://localhost:3000/api/cafe/settings', {
            method: 'GET',
            token: ownerToken,
        }));
        expect(settingsAfterVerify.status).toBe(200);
        const settingsJson = await settingsAfterVerify.json();
        expect(settingsJson.user?.emailVerified).toBe(true);
        expect(settingsJson.user?.email).toBe('owner@cafe.test');
    });

    it('issues single-use 30m reset link, enforces expiry/reuse, invalidates sessions & notifies owner', async () => {
        // Request 2 reset links so we verify second token is invalidated after first is used
        const f1 = await forgotPasswordRoute(makeReq('http://localhost:3000/api/auth/forgot-password', {
            ip: '198.51.102.1',
            body: { cafeId: 'CAFE001', email: 'owner@cafe.test' },
        }));
        const f2 = await forgotPasswordRoute(makeReq('http://localhost:3000/api/auth/forgot-password', {
            ip: '198.51.102.2',
            body: { cafeId: 'CAFE001', email: 'owner@cafe.test' },
        }));
        expect(f1.status).toBe(200);
        expect(f2.status).toBe(200);
        expect(sentEmails).toHaveLength(2);

        const rawToken1 = decodeURIComponent(sentEmails[0].text.match(/token=([^\s]+)/)[1]);
        const rawToken2 = decodeURIComponent(sentEmails[1].text.match(/token=([^\s]+)/)[1]);

        // Seed an expired reset token directly to test expiry rejection
        const expiredRaw = 'expired-token-sample-xyz';
        await activeSql`
            INSERT INTO password_reset_tokens (id, token_hash, user_id, cafe_id, expires_at)
            VALUES ('exp-1', ${hashSecretToken(expiredRaw)}, 'owner-CAFE001', 'CAFE001', NOW() - INTERVAL '1 minute')
        `;
        const expiredRes = await resetPasswordRoute(makeReq('http://localhost:3000/api/auth/reset-password', {
            ip: '198.51.102.3',
            body: { token: expiredRaw, newPassword: 'BrandNewStrongPassword99!' },
        }));
        expect(expiredRes.status).toBe(400);

        // Policy rejection does not consume token1
        const weakRes = await resetPasswordRoute(makeReq('http://localhost:3000/api/auth/reset-password', {
            ip: '198.51.102.3',
            body: { token: rawToken1, newPassword: 'short' },
        }));
        expect(weakRes.status).toBe(400);

        // Complete valid reset
        const resetOk = await resetPasswordRoute(makeReq('http://localhost:3000/api/auth/reset-password', {
            ip: '198.51.102.3',
            body: { token: rawToken1, newPassword: 'ResetOwnerStrongPass99!' },
        }));
        expect(resetOk.status).toBe(200);
        expect(sentEmails).toHaveLength(3);
        expect(sentEmails[2].template).toBe('password_changed_notice');

        // Prior owner session must now be invalidated (token_version incremented)
        const oldSessionRes = await listOrders(
            makeReq('http://localhost:3000/api/orders/CAFE001', { method: 'GET', token: ownerToken }),
            { params: Promise.resolve({ cafeId: 'CAFE001' }) }
        );
        expect(oldSessionRes.status).toBe(401);

        // Reuse of token1 AND usage of older token2 must both fail (400)
        const reuse1 = await resetPasswordRoute(makeReq('http://localhost:3000/api/auth/reset-password', {
            ip: '198.51.102.4',
            body: { token: rawToken1, newPassword: 'AnotherStrongPassword99!' },
        }));
        const reuse2 = await resetPasswordRoute(makeReq('http://localhost:3000/api/auth/reset-password', {
            ip: '198.51.102.5',
            body: { token: rawToken2, newPassword: 'AnotherStrongPassword99!' },
        }));
        expect(reuse1.status).toBe(400);
        expect(reuse2.status).toBe(400);

        // New password works for login!
        const newLogin = await loginRoute(makeReq('http://localhost:3000/api/auth/login', {
            ip: '198.51.102.6',
            body: { cafeId: 'CAFE001', password: 'ResetOwnerStrongPass99!' },
        }));
        expect(newLogin.status).toBe(200);

        // Verify persistent rate limit on forgot-password per cafe (already had 4 for CAFE001 above; 5th succeeds, 6th returns 429)
        const fifthOk = await forgotPasswordRoute(makeReq('http://localhost:3000/api/auth/forgot-password', {
            ip: '198.51.103.1',
            body: { cafeId: 'CAFE001', email: 'owner@cafe.test' },
        }));
        expect(fifthOk.status).toBe(200);
        const rateLimited = await forgotPasswordRoute(makeReq('http://localhost:3000/api/auth/forgot-password', {
            ip: '198.51.103.99',
            body: { cafeId: 'CAFE001', email: 'owner@cafe.test' },
        }));
        expect(rateLimited.status).toBe(429);
    });

    it('resolves onboarding deadlock when owner has both email_verification_required and must_change_password', async () => {
        const prevSql = activeSql;
        const instance = await createInMemoryPostgres();
        activeSql = instance.sql;
        try {
            const sql007 = fs.readFileSync(path.join(migrationsDir, '007_signup_and_verification_guards.sql'), 'utf8');
            const sql010 = fs.readFileSync(path.join(migrationsDir, '010_superadmin_temp_password.sql'), 'utf8');
            for (const stmt of [
                ...splitSqlStatements(sql001),
                ...splitSqlStatements(sql003),
                ...splitSqlStatements(sql004),
                ...splitSqlStatements(sql007),
                ...splitSqlStatements(sql010),
            ]) {
                await activeSql.query(stmt);
            }

            const tempPass = 'TempDualLockPass123!';
            const tempHash = bcrypt.hashSync(tempPass, 4);
            await activeSql`
                INSERT INTO cafes (id, slug, name, password, owner_email, token_version)
                VALUES ('c-dual', 'DUAL01', 'Dual Lock Cafe', ${tempHash}, 'dual@cafe.test', 1)
            `;
            await activeSql`
                INSERT INTO cafe_users (
                    id, cafe_id, name, username, email, password_hash, role,
                    is_active, must_change_password, email_verification_required, token_version
                )
                VALUES (
                    'u-dual-1', 'DUAL01', 'Dual Owner', 'owner', 'dual@cafe.test', ${tempHash}, 'owner',
                    true, true, true, 1
                )
            `;
            await activeSql`
                INSERT INTO cafes (id, slug, name, password, owner_email, token_version)
                VALUES ('c-dual2', 'DUAL02', 'Dual Lock Cafe 2', ${tempHash}, 'dual2@cafe.test', 1)
            `;
            await activeSql`
                INSERT INTO cafe_users (
                    id, cafe_id, name, username, email, password_hash, role,
                    is_active, must_change_password, email_verification_required, token_version
                )
                VALUES (
                    'u-dual-2', 'DUAL02', 'Dual Owner 2', 'owner', 'dual2@cafe.test', ${tempHash}, 'owner',
                    true, true, true, 1
                )
            `;

            // Flow A: verify email first, then change password
            const loginA = await loginRoute(makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'DUAL01', password: tempPass },
                ip: '198.51.104.1',
            }));
            expect(loginA.status).toBe(200);
            let tokenA = extractCookieToken(loginA);

            const blockedOrdersBefore = await listOrders(
                makeReq('http://localhost:3000/api/orders/DUAL01', { method: 'GET', token: tokenA }),
                { params: Promise.resolve({ cafeId: 'DUAL01' }) }
            );
            expect(blockedOrdersBefore.status).toBe(403);

            const reqOtp = await requestCodeRoute(makeReq('http://localhost:3000/api/cafe/contact/request-code', {
                token: tokenA,
                ip: '198.51.104.2',
                body: { email: 'dual@cafe.test' },
            }));
            expect(reqOtp.status).toBe(200);
            const otpCode = sentEmails[sentEmails.length - 1].text.match(/\b(\d{6})\b/)[1];

            const verifyOtp = await verifyCodeRoute(makeReq('http://localhost:3000/api/cafe/contact/verify-code', {
                token: tokenA,
                ip: '198.51.104.2',
                body: { code: otpCode },
            }));
            expect(verifyOtp.status).toBe(200);

            // Still blocked from normal APIs until temporary password is changed
            const blockedOrdersMid = await listOrders(
                makeReq('http://localhost:3000/api/orders/DUAL01', { method: 'GET', token: tokenA }),
                { params: Promise.resolve({ cafeId: 'DUAL01' }) }
            );
            expect(blockedOrdersMid.status).toBe(403);

            const changePwA = await changePasswordRoute(makeReq('http://localhost:3000/api/auth/change-password', {
                token: tokenA,
                ip: '198.51.104.2',
                body: { currentPassword: tempPass, newPassword: 'FreshStrongOwnerPass123!' },
            }));
            expect(changePwA.status).toBe(200);
            tokenA = extractCookieToken(changePwA);

            const okOrdersA = await listOrders(
                makeReq('http://localhost:3000/api/orders/DUAL01', { method: 'GET', token: tokenA }),
                { params: Promise.resolve({ cafeId: 'DUAL01' }) }
            );
            expect(okOrdersA.status).toBe(200);

            // Flow B: change password first, then verify email
            const loginB = await loginRoute(makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'DUAL02', password: tempPass },
                ip: '198.51.104.10',
            }));
            let tokenB = extractCookieToken(loginB);

            const changePwB = await changePasswordRoute(makeReq('http://localhost:3000/api/auth/change-password', {
                token: tokenB,
                ip: '198.51.104.11',
                body: { currentPassword: tempPass, newPassword: 'FreshStrongOwnerPass456!' },
            }));
            expect(changePwB.status).toBe(200);
            tokenB = extractCookieToken(changePwB);

            const reqOtpB = await requestCodeRoute(makeReq('http://localhost:3000/api/cafe/contact/request-code', {
                token: tokenB,
                ip: '198.51.104.11',
                body: { email: 'dual2@cafe.test' },
            }));
            expect(reqOtpB.status).toBe(200);
            const otpCodeB = sentEmails[sentEmails.length - 1].text.match(/\b(\d{6})\b/)[1];

            const verifyOtpB = await verifyCodeRoute(makeReq('http://localhost:3000/api/cafe/contact/verify-code', {
                token: tokenB,
                ip: '198.51.104.11',
                body: { code: otpCodeB },
            }));
            expect(verifyOtpB.status).toBe(200);

            const okOrdersB = await listOrders(
                makeReq('http://localhost:3000/api/orders/DUAL02', { method: 'GET', token: tokenB }),
                { params: Promise.resolve({ cafeId: 'DUAL02' }) }
            );
            expect(okOrdersB.status).toBe(200);
        } finally {
            activeSql = prevSql;
            await instance.pg.close();
        }
    }, 30000);

    it('supports verified manager and staff password reset tokens without altering owner cafes.password, and enforces single-use', async () => {
        const prevCafeRows = await activeSql`SELECT password, COALESCE(token_version, 1) AS token_version FROM cafes WHERE slug = 'CAFE001'`;
        const ownerCafeHashBefore = prevCafeRows[0].password;
        const ownerCafeVerBefore = prevCafeRows[0].token_version;

        // Seed a verified manager user + two unused reset tokens (one for manager, one for staff seeded in beforeAll)
        const mgrHash = bcrypt.hashSync('ManagerInitPass123!', 4);
        await activeSql`
            INSERT INTO cafe_users (id, cafe_id, name, username, email, email_verified_at, password_hash, role, must_change_password, token_version)
            VALUES ('mgr-reset-1', 'CAFE001', 'Manager Reset', 'mgrreset', 'mgr@cafe.test', NOW(), ${mgrHash}, 'manager', true, 1)
        `;

        const staffTokenRaw1 = 'staff-reset-token-one-xyz';
        const staffTokenRaw2 = 'staff-reset-token-two-xyz';
        const mgrTokenRaw = 'mgr-reset-token-one-xyz';

        await activeSql`
            INSERT INTO password_reset_tokens (id, token_hash, user_id, cafe_id, expires_at)
            VALUES
                ('prt-staff-1', ${hashSecretToken(staffTokenRaw1)}, 'staff-1', 'CAFE001', NOW() + INTERVAL '30 minutes'),
                ('prt-staff-2', ${hashSecretToken(staffTokenRaw2)}, 'staff-1', 'CAFE001', NOW() + INTERVAL '30 minutes'),
                ('prt-mgr-1', ${hashSecretToken(mgrTokenRaw)}, 'mgr-reset-1', 'CAFE001', NOW() + INTERVAL '30 minutes')
        `;

        // Staff completes reset
        const staffResetRes = await resetPasswordRoute(makeReq('http://localhost:3000/api/auth/reset-password', {
            ip: '198.51.107.1',
            body: { token: staffTokenRaw1, newPassword: 'StaffUpdatedStrongPass99!' },
        }));
        expect(staffResetRes.status).toBe(200);

        // Reuse AND sibling token for staff are rejected (400)
        const staffReuse = await resetPasswordRoute(makeReq('http://localhost:3000/api/auth/reset-password', {
            ip: '198.51.107.2',
            body: { token: staffTokenRaw1, newPassword: 'StaffAnotherPass99!' },
        }));
        const staffSibling = await resetPasswordRoute(makeReq('http://localhost:3000/api/auth/reset-password', {
            ip: '198.51.107.3',
            body: { token: staffTokenRaw2, newPassword: 'StaffAnotherPass99!' },
        }));
        expect(staffReuse.status).toBe(400);
        expect(staffSibling.status).toBe(400);

        // Staff token_version incremented and can log in with new password
        const [staffAfter] = await activeSql`SELECT token_version, must_change_password FROM cafe_users WHERE id = 'staff-1'`;
        expect(staffAfter.token_version).toBe(2);
        expect(staffAfter.must_change_password).toBe(false);

        const staffLogin = await loginRoute(makeReq('http://localhost:3000/api/auth/login', {
            ip: '198.51.107.4',
            body: { cafeId: 'CAFE001', username: 'staff1', password: 'StaffUpdatedStrongPass99!' },
        }));
        expect(staffLogin.status).toBe(200);

        // Manager completes reset cleanly as well
        const mgrResetRes = await resetPasswordRoute(makeReq('http://localhost:3000/api/auth/reset-password', {
            ip: '198.51.107.5',
            body: { token: mgrTokenRaw, newPassword: 'ManagerUpdatedStrongPass99!' },
        }));
        expect(mgrResetRes.status).toBe(200);
        const [mgrAfter] = await activeSql`SELECT token_version, must_change_password FROM cafe_users WHERE id = 'mgr-reset-1'`;
        expect(mgrAfter.token_version).toBe(2);
        expect(mgrAfter.must_change_password).toBe(false);

        // Owner cafes.password & token_version MUST remain completely untouched
        const afterCafeRows = await activeSql`SELECT password, COALESCE(token_version, 1) AS token_version FROM cafes WHERE slug = 'CAFE001'`;
        expect(afterCafeRows[0].password).toBe(ownerCafeHashBefore);
        expect(afterCafeRows[0].token_version).toBe(ownerCafeVerBefore);
    }, 30000);
});
