import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import {
    attachPlatformCookie,
    attachPlatformPending2faCookie,
    clearPlatformCookie,
    getPlatformJwtSecret,
    normalizePlatformRole,
    recordPlatformAudit,
    recordStrictPlatformAudit,
    signPlatformPending2faToken,
    signPlatformToken,
} from '@/lib/platformAuth';
import { isTotpEncryptionConfigured } from '@/lib/platformTotp';
import {
    clearPersistentRateLimit,
    enforcePersistentRateLimit,
    getClientIp,
} from '@/lib/rateLimit';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

// Precomputed dummy bcrypt hash so unknown email still triggers constant-work compare.
const DUMMY_BCRYPT_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKxGhuYgD4wB5l0fJ6p6B/3/3v9T8f8S7u2yC';
const INVALID_MESSAGE = 'Invalid email or password';

const PlatformLoginSchema = z.object({
    email: z.string().trim().email().max(160),
    password: z.string().min(1).max(200),
});

async function selectAdminForLogin(sql, email) {
    try {
        const rows = await sql`
            SELECT
                id,
                email,
                name,
                password_hash,
                is_active,
                COALESCE(role, 'super_admin') AS role,
                COALESCE(token_version, 1) AS token_version,
                COALESCE(totp_enabled, false) AS totp_enabled,
                totp_secret_enc
            FROM platform_admins
            WHERE LOWER(email) = ${email}
            LIMIT 1
        `;
        return { admin: rows[0] || null, totpSchemaReady: true };
    } catch (err) {
        if (err?.code !== '42703') throw err;
        try {
            const rows = await sql`
                SELECT
                    id,
                    email,
                    name,
                    password_hash,
                    is_active,
                    COALESCE(token_version, 1) AS token_version,
                    COALESCE(totp_enabled, false) AS totp_enabled,
                    totp_secret_enc
                FROM platform_admins
                WHERE LOWER(email) = ${email}
                LIMIT 1
            `;
            return { admin: rows[0] || null, totpSchemaReady: true };
        } catch (err2) {
            if (err2?.code !== '42703') throw err2;
            // Pre-migration 014 fallback so superadmin login keeps working before `014`/`016` run.
            const rows = await sql`
                SELECT id, email, name, password_hash, is_active, COALESCE(token_version, 1) AS token_version
                FROM platform_admins
                WHERE LOWER(email) = ${email}
                LIMIT 1
            `;
            return { admin: rows[0] || null, totpSchemaReady: false };
        }
    }
}

export async function POST(request) {
    try {
        try {
            getPlatformJwtSecret();
        } catch {
            return NextResponse.json({ message: 'Platform authentication is not configured' }, { status: 503 });
        }

        const body = await request.json().catch(() => ({}));
        const parsed = PlatformLoginSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ message: INVALID_MESSAGE }, { status: 401 });
        }

        const email = parsed.data.email.toLowerCase();
        const password = parsed.data.password;
        const ip = getClientIp(request);

        await ensureSchema();
        const sql = getSql();

        const emailIpLimit = {
            keyPrefix: 'platform-login-email-ip',
            identifier: email,
            includeIp: true,
            maxRequests: 5,
            windowMs: 15 * 60_000,
        };
        const ipLimit = {
            keyPrefix: 'platform-login-ip',
            identifier: '',
            includeIp: true,
            maxRequests: 15,
            windowMs: 15 * 60_000,
        };

        // Atomically consume a login attempt BEFORE fetching admin record or comparing bcrypt hashes.
        const limitErr =
            (await enforcePersistentRateLimit(sql, request, emailIpLimit)) ||
            (await enforcePersistentRateLimit(sql, request, ipLimit));
        if (limitErr) return limitErr;

        const { admin, totpSchemaReady } = await selectAdminForLogin(sql, email);
        const hashToCheck = admin?.password_hash || DUMMY_BCRYPT_HASH;
        const passwordOk = await bcrypt.compare(password, hashToCheck);

        if (!admin || admin.is_active === false || !passwordOk) {
            await recordPlatformAudit(sql, {
                adminId: admin?.id || '',
                adminEmail: email,
                action: 'platform_login_failed',
                ip,
                details: admin?.is_active === false ? 'inactive' : 'invalid_credentials',
            });
            return NextResponse.json({ message: INVALID_MESSAGE }, { status: 401 });
        }

        const totpEnabled = Boolean(admin.totp_enabled);

        if (totpEnabled) {
            // Fail closed: enrolled admins must never bypass 2FA if TOTP_ENCRYPTION_KEY or stored ciphertext is missing.
            if (!isTotpEncryptionConfigured() || !admin.totp_secret_enc) {
                await recordStrictPlatformAudit(sql, {
                    adminId: admin.id,
                    adminEmail: admin.email,
                    action: '2fa_login_failed',
                    ip,
                    details: !admin.totp_secret_enc ? 'missing_totp_secret' : 'totp_encryption_key_missing',
                }).catch(() => {});
                const failRes = NextResponse.json(
                    { message: 'Two-factor authentication is unavailable. Contact platform engineering.' },
                    { status: 503 }
                );
                return clearPlatformCookie(failRes, request);
            }

            await Promise.all([
                clearPersistentRateLimit(sql, request, emailIpLimit),
                recordPlatformAudit(sql, {
                    adminId: admin.id,
                    adminEmail: admin.email,
                    action: 'platform_login_password_verified',
                    ip,
                    details: '2fa_required',
                }),
            ]);

            const pendingToken = signPlatformPending2faToken({
                id: admin.id,
                email: admin.email,
                name: admin.name,
                tokenVersion: Number(admin.token_version),
            });

            const response = NextResponse.json(
                {
                    requires2fa: true,
                    email: admin.email,
                },
                { headers: { 'Cache-Control': 'private, no-store' } }
            );
            return attachPlatformPending2faCookie(response, pendingToken, request);
        }

        await Promise.all([
            clearPersistentRateLimit(sql, request, emailIpLimit),
            sql`UPDATE platform_admins SET last_login_at = NOW() WHERE id = ${admin.id}`,
            recordPlatformAudit(sql, {
                adminId: admin.id,
                adminEmail: admin.email,
                action: 'platform_login_success',
                ip,
                details: totpSchemaReady ? 'totp_not_enrolled' : 'pre_migration_014',
            }),
        ]);

        const adminRole = normalizePlatformRole(admin.role);
        const token = signPlatformToken({
            id: admin.id,
            email: admin.email,
            name: admin.name,
            role: adminRole,
            tokenVersion: Number(admin.token_version),
        });

        const response = NextResponse.json(
            {
                requires2fa: false,
                admin: {
                    id: admin.id,
                    email: admin.email,
                    name: admin.name,
                    role: adminRole,
                    totpEnabled: false,
                    totpSchemaReady,
                },
            },
            { headers: { 'Cache-Control': 'private, no-store' } }
        );
        return attachPlatformCookie(response, token, request);
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/login', message: 'Platform login error' });
        return NextResponse.json({ message: 'Platform login failed' }, { status: 500 });
    }
}
