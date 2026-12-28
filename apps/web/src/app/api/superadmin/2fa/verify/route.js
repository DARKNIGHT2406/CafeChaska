import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import {
    attachPlatformCookie,
    recordStrictPlatformAudit,
    requirePlatformPending2fa,
    signPlatformToken,
} from '@/lib/platformAuth';
import {
    decryptTotpSecret,
    hashBackupCode,
    isBackupCodeFormat,
    isTotpEncryptionConfigured,
    normalizeTotpCode,
    TotpConfigError,
    TotpDecryptError,
    verifyTotpCode,
} from '@/lib/platformTotp';
import {
    checkPersistentRateLimit,
    clearPersistentRateLimit,
    getClientIp,
    incrementPersistentRateLimit,
} from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const Verify2faSchema = z.object({
    code: z.string().trim().min(6, 'Verification code is required').max(32),
});

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requirePlatformPending2fa(request);
        if (auth.errorResponse) return auth.errorResponse;
        const admin = auth.admin;

        if (!isTotpEncryptionConfigured()) {
            return NextResponse.json(
                { message: 'Two-factor authentication encryption key is not configured' },
                { status: 503 }
            );
        }

        const body = await request.json().catch(() => ({}));
        const parsed = Verify2faSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error.issues[0]?.message || 'Verification code is required' },
                { status: 400 }
            );
        }

        const rawCode = parsed.data.code;
        const normalizedTotp = normalizeTotpCode(rawCode);
        const isTotpInput = /^\d{6}$/.test(normalizedTotp);
        const isBackupInput = !isTotpInput && isBackupCodeFormat(rawCode);
        const ip = getClientIp(request);

        await ensureSchema();
        const sql = getSql();

        const adminLimit = {
            keyPrefix: 'platform-2fa-admin',
            identifier: admin.id,
            includeIp: false,
            maxRequests: 5,
            windowMs: 15 * 60_000,
        };
        const ipLimit = {
            keyPrefix: 'platform-2fa-ip',
            identifier: '',
            includeIp: true,
            maxRequests: 15,
            windowMs: 15 * 60_000,
        };

        const limitErr =
            (await checkPersistentRateLimit(sql, request, adminLimit)) ||
            (await checkPersistentRateLimit(sql, request, ipLimit));
        if (limitErr) return limitErr;

        if (!isTotpInput && !isBackupInput) {
            await Promise.all([
                incrementPersistentRateLimit(sql, request, adminLimit),
                incrementPersistentRateLimit(sql, request, ipLimit),
                recordStrictPlatformAudit(sql, {
                    adminId: admin.id,
                    adminEmail: admin.email,
                    action: '2fa_login_failed',
                    ip,
                    details: 'invalid_code_format',
                }).catch(() => {}),
            ]);
            return NextResponse.json(
                { message: 'Enter a 6-digit authenticator code or 10-character backup code' },
                { status: 400 }
            );
        }

        if (isTotpInput) {
            let secret;
            try {
                secret = decryptTotpSecret(admin.totpSecretEnc);
            } catch (err) {
                if (err instanceof TotpConfigError || err instanceof TotpDecryptError) {
                    await recordStrictPlatformAudit(sql, {
                        adminId: admin.id,
                        adminEmail: admin.email,
                        action: '2fa_login_failed',
                        ip,
                        details: err instanceof TotpConfigError ? 'totp_key_error' : 'totp_decrypt_error',
                    }).catch(() => {});
                    return NextResponse.json(
                        { message: 'Two-factor authentication configuration error' },
                        { status: 503 }
                    );
                }
                throw err;
            }

            const verification = verifyTotpCode({
                secret,
                code: normalizedTotp,
                lastUsedStep: admin.totpLastUsedStep,
            });

            if (!verification.valid || typeof verification.timeStep !== 'number') {
                await Promise.all([
                    incrementPersistentRateLimit(sql, request, adminLimit),
                    incrementPersistentRateLimit(sql, request, ipLimit),
                    recordStrictPlatformAudit(sql, {
                        adminId: admin.id,
                        adminEmail: admin.email,
                        action: '2fa_login_failed',
                        ip,
                        details: verification.reason === 'replayed' ? 'totp_replayed' : 'invalid_totp',
                    }),
                ]);
                return NextResponse.json({ message: 'Invalid or already-used verification code' }, { status: 401 });
            }

            const auditId = crypto.randomUUID();
            const beforeJson = JSON.stringify({ totpLastUsedStep: admin.totpLastUsedStep });
            const afterJson = JSON.stringify({ totpLastUsedStep: verification.timeStep });

            // Single atomic CTE: conditionally advances totp_last_used_step AND appends audit row in one transaction.
            const verifiedRows = await sql`
                WITH verified AS (
                    UPDATE platform_admins
                    SET totp_last_used_step = ${verification.timeStep},
                        last_login_at = NOW()
                    WHERE id = ${admin.id}
                      AND totp_enabled = true
                      AND is_active = true
                      AND COALESCE(token_version, 1) = ${admin.tokenVersion}
                      AND (totp_last_used_step IS NULL OR totp_last_used_step < ${verification.timeStep})
                    RETURNING id
                )
                INSERT INTO platform_audit_logs (
                    id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state
                )
                SELECT
                    ${auditId},
                    ${admin.id},
                    ${admin.email},
                    '2fa_login_verified',
                    '',
                    ${ip},
                    ${`step=${verification.timeStep}`},
                    ${beforeJson}::jsonb,
                    ${afterJson}::jsonb
                FROM verified
                RETURNING id
            `;

            if (verifiedRows.length === 0) {
                await Promise.all([
                    incrementPersistentRateLimit(sql, request, adminLimit),
                    incrementPersistentRateLimit(sql, request, ipLimit),
                    recordStrictPlatformAudit(sql, {
                        adminId: admin.id,
                        adminEmail: admin.email,
                        action: '2fa_login_failed',
                        ip,
                        details: 'totp_replayed_concurrent',
                    }),
                ]);
                return NextResponse.json({ message: 'Verification code already used. Wait for the next code.' }, { status: 401 });
            }
        } else {
            const codeHash = hashBackupCode(admin.id, rawCode);
            const auditId = crypto.randomUUID();

            // Atomic backup-code consumption + audit insert so concurrent requests cannot reuse the same code.
            const consumedRows = await sql`
                WITH consumed AS (
                    UPDATE platform_admin_backup_codes
                    SET used_at = NOW()
                    WHERE admin_id = ${admin.id}
                      AND code_hash = ${codeHash}
                      AND used_at IS NULL
                    RETURNING id
                ),
                touched AS (
                    UPDATE platform_admins
                    SET last_login_at = NOW()
                    FROM consumed
                    WHERE platform_admins.id = ${admin.id}
                      AND platform_admins.totp_enabled = true
                      AND platform_admins.is_active = true
                      AND COALESCE(platform_admins.token_version, 1) = ${admin.tokenVersion}
                    RETURNING consumed.id AS backup_code_id
                )
                INSERT INTO platform_audit_logs (
                    id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state
                )
                SELECT
                    ${auditId},
                    ${admin.id},
                    ${admin.email},
                    '2fa_backup_code_used',
                    '',
                    ${ip},
                    'backup_code_consumed',
                    ${JSON.stringify({ usedAt: null })}::jsonb,
                    jsonb_build_object('backupCodeId', touched.backup_code_id)
                FROM touched
                RETURNING id
            `;

            if (consumedRows.length === 0) {
                await Promise.all([
                    incrementPersistentRateLimit(sql, request, adminLimit),
                    incrementPersistentRateLimit(sql, request, ipLimit),
                    recordStrictPlatformAudit(sql, {
                        adminId: admin.id,
                        adminEmail: admin.email,
                        action: '2fa_login_failed',
                        ip,
                        details: 'invalid_or_used_backup_code',
                    }),
                ]);
                return NextResponse.json({ message: 'Invalid or already-used backup code' }, { status: 401 });
            }
        }

        await clearPersistentRateLimit(sql, request, adminLimit);

        const sessionToken = signPlatformToken({
            id: admin.id,
            email: admin.email,
            name: admin.name,
            tokenVersion: admin.tokenVersion,
        });

        const response = NextResponse.json({
            ok: true,
            admin: {
                id: admin.id,
                email: admin.email,
                name: admin.name,
                totpEnabled: true,
            },
        });
        return attachPlatformCookie(response, sessionToken, request);
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/2fa/verify', message: 'Platform 2FA verify error' });
        return NextResponse.json({ message: 'Failed to verify two-factor code' }, { status: 500 });
    }
}
