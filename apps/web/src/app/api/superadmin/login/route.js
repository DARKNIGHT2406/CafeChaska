import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import {
    attachPlatformCookie,
    getPlatformJwtSecret,
    recordPlatformAudit,
    signPlatformToken,
} from '@/lib/platformAuth';
import {
    checkPersistentRateLimit,
    clearPersistentRateLimit,
    getClientIp,
    incrementPersistentRateLimit,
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

        const limitErr =
            (await checkPersistentRateLimit(sql, request, emailIpLimit)) ||
            (await checkPersistentRateLimit(sql, request, ipLimit));
        if (limitErr) return limitErr;

        const rows = await sql`
            SELECT id, email, name, password_hash, is_active, COALESCE(token_version, 1) AS token_version
            FROM platform_admins
            WHERE LOWER(email) = ${email}
            LIMIT 1
        `;
        const admin = rows[0] || null;
        const hashToCheck = admin?.password_hash || DUMMY_BCRYPT_HASH;
        const passwordOk = await bcrypt.compare(password, hashToCheck);

        if (!admin || admin.is_active === false || !passwordOk) {
            await Promise.all([
                incrementPersistentRateLimit(sql, request, emailIpLimit),
                incrementPersistentRateLimit(sql, request, ipLimit),
                recordPlatformAudit(sql, {
                    adminId: admin?.id || '',
                    adminEmail: email,
                    action: 'platform_login_failed',
                    ip,
                    details: admin?.is_active === false ? 'inactive' : 'invalid_credentials',
                }),
            ]);
            return NextResponse.json({ message: INVALID_MESSAGE }, { status: 401 });
        }

        await Promise.all([
            clearPersistentRateLimit(sql, request, emailIpLimit),
            sql`UPDATE platform_admins SET last_login_at = NOW() WHERE id = ${admin.id}`,
            recordPlatformAudit(sql, {
                adminId: admin.id,
                adminEmail: admin.email,
                action: 'platform_login_success',
                ip,
            }),
        ]);

        const token = signPlatformToken({
            id: admin.id,
            email: admin.email,
            name: admin.name,
            tokenVersion: Number(admin.token_version),
        });

        const response = NextResponse.json({
            admin: { id: admin.id, email: admin.email, name: admin.name },
        });
        return attachPlatformCookie(response, token, request);
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/login', message: 'Platform login error' });
        return NextResponse.json({ message: 'Platform login failed' }, { status: 500 });
    }
}
