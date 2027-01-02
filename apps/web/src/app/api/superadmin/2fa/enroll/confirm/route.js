import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import {
    attachPlatformCookie,
    recordStrictPlatformAudit,
    requirePlatformAdmin,
    signPlatformToken,
    writePlatformAuditLogTx,
} from '@/lib/platformAuth';
import {
    decryptTotpSecret,
    generateBackupCodes,
    isTotpEncryptionConfigured,
    normalizeTotpCode,
    TotpConfigError,
    TotpDecryptError,
    verifyTotpCode,
} from '@/lib/platformTotp';
import {
    clearPersistentRateLimit,
    enforcePersistentRateLimit,
    getClientIp,
} from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const EnrollConfirmSchema = z.object({
    code: z.string().trim().min(6, 'Enter the 6-digit code from your Authenticator app').max(16),
});

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        if (!isTotpEncryptionConfigured()) {
            return NextResponse.json(
                { message: 'TOTP_ENCRYPTION_KEY is not configured on the server' },
                { status: 503 }
            );
        }

        const body = await request.json().catch(() => ({}));
        const ip = getClientIp(request);
        await ensureSchema();
        const sql = getSql();

        const confirmLimit = {
            keyPrefix: 'platform-2fa-enroll-confirm',
            identifier: auth.admin.id,
            includeIp: true,
            maxRequests: 5,
            windowMs: 15 * 60_000,
        };
        // Atomically consume an attempt BEFORE verifying TOTP code.
        const limitErr = await enforcePersistentRateLimit(sql, request, confirmLimit);
        if (limitErr) return limitErr;

        const parsed = EnrollConfirmSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error.issues[0]?.message || '6-digit verification code is required' },
                { status: 400 }
            );
        }

        const normalized = normalizeTotpCode(parsed.data.code);
        if (!/^\d{6}$/.test(normalized)) {
            return NextResponse.json({ message: 'Please enter a valid 6-digit authenticator code' }, { status: 400 });
        }

        let rows;
        try {
            rows = await sql`
                SELECT
                    id,
                    COALESCE(totp_enabled, false) AS totp_enabled,
                    totp_secret_enc,
                    COALESCE(token_version, 1) AS token_version
                FROM platform_admins
                WHERE id = ${auth.admin.id}
                LIMIT 1
            `;
        } catch (err) {
            if (err?.code === '42703') {
                return NextResponse.json(
                    { message: 'Two-factor authentication requires database migration 014. Run npm run migrate first.' },
                    { status: 503 }
                );
            }
            throw err;
        }

        if (rows.length === 0) {
            return NextResponse.json({ message: 'Platform account not found' }, { status: 404 });
        }
        const adminRow = rows[0];

        if (adminRow.totp_enabled === true) {
            return NextResponse.json(
                { message: 'Two-factor authentication is already enabled' },
                { status: 409 }
            );
        }
        if (!adminRow.totp_secret_enc) {
            return NextResponse.json(
                { message: 'No pending 2FA setup found. Start enrollment with your password first.' },
                { status: 400 }
            );
        }

        let secret;
        try {
            secret = decryptTotpSecret(String(adminRow.totp_secret_enc));
        } catch (err) {
            if (err instanceof TotpConfigError || err instanceof TotpDecryptError) {
                return NextResponse.json(
                    { message: 'Unable to verify stored 2FA setup. Restart enrollment.' },
                    { status: 503 }
                );
            }
            throw err;
        }

        const verification = verifyTotpCode({ secret, code: normalized });
        if (!verification.valid || typeof verification.timeStep !== 'number') {
            await recordStrictPlatformAudit(sql, {
                adminId: auth.admin.id,
                adminEmail: auth.admin.email,
                action: '2fa_login_failed',
                ip,
                details: 'enroll_confirm_invalid_totp',
            }).catch(() => {});
            return NextResponse.json({ message: 'Invalid 6-digit verification code' }, { status: 401 });
        }

        const currentTokenVersion = Number(adminRow.token_version);
        const nextTokenVersion = currentTokenVersion + 1;
        const { plaintextCodes, hashedCodes } = generateBackupCodes(auth.admin.id, 10);

        const txResults = await sql.transaction((tx) => [
            tx`
                UPDATE platform_admins
                SET totp_enabled = true,
                    totp_enabled_at = NOW(),
                    totp_last_used_step = ${verification.timeStep},
                    token_version = COALESCE(token_version, 1) + 1
                WHERE id = ${auth.admin.id}
                  AND COALESCE(totp_enabled, false) = false
                  AND COALESCE(token_version, 1) = ${currentTokenVersion}
                RETURNING id, COALESCE(token_version, 1) AS token_version
            `,
            tx`
                UPDATE platform_admin_backup_codes
                SET used_at = NOW()
                WHERE admin_id = ${auth.admin.id}
                  AND used_at IS NULL
                  AND EXISTS (
                      SELECT 1
                      FROM platform_admins
                      WHERE id = ${auth.admin.id}
                        AND COALESCE(token_version, 1) = ${nextTokenVersion}
                  )
            `,
            ...hashedCodes.map(
                (codeHash) => tx`
                    INSERT INTO platform_admin_backup_codes (id, admin_id, code_hash)
                    SELECT ${crypto.randomUUID()}, ${auth.admin.id}, ${codeHash}
                    WHERE EXISTS (
                        SELECT 1
                        FROM platform_admins
                        WHERE id = ${auth.admin.id}
                          AND COALESCE(token_version, 1) = ${nextTokenVersion}
                    )
                `
            ),
            writePlatformAuditLogTx(tx, {
                adminId: auth.admin.id,
                adminEmail: auth.admin.email,
                action: '2fa_enabled',
                ip,
                details: 'backupCodes=10',
                beforeState: { totpEnabled: false, tokenVersion: currentTokenVersion },
                afterState: { totpEnabled: true, tokenVersion: nextTokenVersion },
            }),
        ]);

        const updatedAdmin = txResults?.[0]?.[0];
        if (!updatedAdmin) {
            return NextResponse.json(
                { message: 'Two-factor authentication state changed concurrently. Please refresh and try again.' },
                { status: 409 }
            );
        }

        await clearPersistentRateLimit(sql, request, confirmLimit);

        const freshToken = signPlatformToken({
            id: auth.admin.id,
            email: auth.admin.email,
            name: auth.admin.name,
            role: auth.admin.role,
            tokenVersion: Number(updatedAdmin.token_version),
        });

        const response = NextResponse.json(
            {
                ok: true,
                totpEnabled: true,
                tokenVersion: Number(updatedAdmin.token_version),
                backupCodes: plaintextCodes,
            },
            { headers: { 'Cache-Control': 'private, no-store' } }
        );
        return attachPlatformCookie(response, freshToken, request);
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/2fa/enroll/confirm', message: 'Platform 2FA enroll confirm error' });
        return NextResponse.json({ message: 'Failed to enable two-factor authentication' }, { status: 500 });
    }
}
