import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import {
    recordStrictPlatformAudit,
    requirePlatformAdmin,
    writePlatformAuditLogTx,
} from '@/lib/platformAuth';
import {
    encryptTotpSecret,
    generateTotpSetup,
    isTotpEncryptionConfigured,
} from '@/lib/platformTotp';
import {
    clearPersistentRateLimit,
    enforcePersistentRateLimit,
    getClientIp,
} from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const EnrollStartSchema = z.object({
    currentPassword: z.string().min(1, 'Current password is required').max(200),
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

        const pwLimit = {
            keyPrefix: 'platform-2fa-enroll-pw',
            identifier: auth.admin.id,
            includeIp: true,
            maxRequests: 5,
            windowMs: 15 * 60_000,
        };
        // Atomically consume an attempt BEFORE parsing/checking password.
        const limitErr = await enforcePersistentRateLimit(sql, request, pwLimit);
        if (limitErr) return limitErr;

        const parsed = EnrollStartSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error.issues[0]?.message || 'Current password is required' },
                { status: 400 }
            );
        }

        let rows;
        try {
            rows = await sql`
                SELECT id, password_hash, COALESCE(totp_enabled, false) AS totp_enabled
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

        const passwordOk = await bcrypt.compare(parsed.data.currentPassword, String(adminRow.password_hash || ''));
        if (!passwordOk) {
            await recordStrictPlatformAudit(sql, {
                adminId: auth.admin.id,
                adminEmail: auth.admin.email,
                action: '2fa_login_failed',
                ip,
                details: 'enroll_start_reauth_failed',
            }).catch(() => {});
            return NextResponse.json({ message: 'Incorrect current password' }, { status: 401 });
        }

        if (adminRow.totp_enabled === true) {
            return NextResponse.json(
                { message: 'Two-factor authentication is already enabled on this account' },
                { status: 409 }
            );
        }

        const { secret, otpauthUri, qrDataUrl } = await generateTotpSetup({
            email: auth.admin.email,
        });
        const encryptedSecret = encryptTotpSecret(secret);

        await sql.transaction((tx) => [
            tx`
                UPDATE platform_admins
                SET totp_secret_enc = ${encryptedSecret}
                WHERE id = ${auth.admin.id}
                  AND COALESCE(totp_enabled, false) = false
            `,
            writePlatformAuditLogTx(tx, {
                adminId: auth.admin.id,
                adminEmail: auth.admin.email,
                action: '2fa_enroll_started',
                ip,
                details: 'totp_setup_initialized',
                beforeState: { totpEnabled: false },
                afterState: { totpEnabled: false, setupPending: true },
            }),
        ]);

        await clearPersistentRateLimit(sql, request, pwLimit);

        return NextResponse.json(
            {
                qrDataUrl,
                manualEntryKey: secret,
                otpauthUri,
            },
            { headers: { 'Cache-Control': 'private, no-store' } }
        );
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/2fa/enroll/start', message: 'Platform 2FA enroll start error' });
        return NextResponse.json({ message: 'Failed to start two-factor setup' }, { status: 500 });
    }
}
