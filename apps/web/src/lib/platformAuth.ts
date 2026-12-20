import jwt from 'jsonwebtoken';
import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { ensureSchema, getSql } from '@/lib/db';

export const PLATFORM_COOKIE_NAME = 'platform_token';
const PLATFORM_TOKEN_TTL = '4h';

export function getPlatformJwtSecret(): string {
    const secret = process.env.PLATFORM_JWT_SECRET;
    if (!secret || secret.trim().length < 16) {
        throw new Error('PLATFORM_JWT_SECRET is missing or too short (minimum 16 characters required)');
    }
    return secret;
}

export function signPlatformToken(admin: {
    id: string;
    email: string;
    name: string;
    tokenVersion?: number;
}): string {
    const tokenVersion = Number.isInteger(admin.tokenVersion) ? Number(admin.tokenVersion) : 1;
    return jwt.sign(
        {
            scope: 'platform',
            adminId: admin.id,
            email: admin.email,
            name: admin.name,
            tokenVersion,
        },
        getPlatformJwtSecret(),
        { expiresIn: PLATFORM_TOKEN_TTL }
    );
}

export function verifyPlatformJwtToken(token: string) {
    return jwt.verify(token, getPlatformJwtSecret());
}

export function extractPlatformTokenFromRequest(request: Request): string | null {
    const cookieHeader = request.headers.get('cookie') || '';
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        const key = part.slice(0, idx).trim();
        if (key === PLATFORM_COOKIE_NAME) {
            try {
                return decodeURIComponent(part.slice(idx + 1).trim());
            } catch {
                return part.slice(idx + 1).trim();
            }
        }
    }
    return null;
}

function shouldUseSecureCookie(request: Request): boolean {
    const forwardedProto = request.headers.get('x-forwarded-proto');
    if (forwardedProto) {
        return forwardedProto.split(',')[0].trim() === 'https';
    }
    try {
        return new URL(request.url).protocol === 'https:';
    } catch {
        return process.env.NODE_ENV === 'production';
    }
}

export function attachPlatformCookie(response: NextResponse, token: string, request: Request) {
    response.cookies.set(PLATFORM_COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: shouldUseSecureCookie(request),
        path: '/',
        maxAge: 4 * 60 * 60,
    });
    return response;
}

export function clearPlatformCookie(response: NextResponse, request: Request) {
    response.cookies.set(PLATFORM_COOKIE_NAME, '', {
        httpOnly: true,
        sameSite: 'lax',
        secure: shouldUseSecureCookie(request),
        path: '/',
        maxAge: 0,
    });
    return response;
}

async function verifyLivePlatformAdmin(token: string) {
    const decoded = verifyPlatformJwtToken(token) as Record<string, unknown>;
    if (decoded?.scope !== 'platform' || typeof decoded?.adminId !== 'string' || !decoded.adminId) {
        return { errorResponse: NextResponse.json({ message: 'Invalid platform token' }, { status: 401 }) };
    }
    const tokenVersion = Number.isInteger(decoded?.tokenVersion) ? Number(decoded.tokenVersion) : 1;

    await ensureSchema();
    const sql = getSql();
    const rows = await sql`
        SELECT id, email, name, is_active, COALESCE(token_version, 1) AS token_version
        FROM platform_admins
        WHERE id = ${decoded.adminId}
        LIMIT 1
    `;
    if (rows.length === 0) {
        return { errorResponse: NextResponse.json({ message: 'Platform account not found' }, { status: 401 }) };
    }
    const admin = rows[0];
    if (admin.is_active === false || Number(admin.token_version) !== tokenVersion) {
        return { errorResponse: NextResponse.json({ message: 'Platform session expired' }, { status: 401 }) };
    }
    return {
        admin: {
            id: String(admin.id),
            email: String(admin.email),
            name: String(admin.name || 'Platform Admin'),
            tokenVersion: Number(admin.token_version),
        },
    };
}

export async function requirePlatformAdmin(request: Request) {
    try {
        getPlatformJwtSecret();
    } catch {
        return { errorResponse: NextResponse.json({ message: 'Platform authentication is not configured' }, { status: 503 }) };
    }

    const token = extractPlatformTokenFromRequest(request);
    if (!token) {
        return { errorResponse: NextResponse.json({ message: 'Platform authentication required' }, { status: 401 }) };
    }

    try {
        return await verifyLivePlatformAdmin(token);
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.name : '';
        if (msg === 'JsonWebTokenError' || msg === 'TokenExpiredError' || msg === 'NotBeforeError') {
            return { errorResponse: NextResponse.json({ message: 'Invalid or expired platform token' }, { status: 401 }) };
        }
        return { errorResponse: NextResponse.json({ message: 'Platform authentication service unavailable' }, { status: 503 }) };
    }
}

export async function loadPlatformAdminFromCookies(cookieStore: { get: (name: string) => { value?: string } | undefined }) {
    try {
        getPlatformJwtSecret();
        const token = cookieStore.get(PLATFORM_COOKIE_NAME)?.value;
        if (!token) return null;
        const result = await verifyLivePlatformAdmin(token);
        return result.admin || null;
    } catch {
        return null;
    }
}

export async function recordPlatformAudit(
    sql: ReturnType<typeof getSql>,
    {
        adminId = '',
        adminEmail = '',
        action,
        targetCafeSlug = '',
        ip = '',
        details = '',
    }: {
        adminId?: string;
        adminEmail?: string;
        action: string;
        targetCafeSlug?: string;
        ip?: string;
        details?: string;
    }
) {
    try {
        await sql`
            INSERT INTO platform_audit_logs (id, admin_id, admin_email, action, target_cafe_slug, ip, details)
            VALUES (
                ${crypto.randomUUID()},
                ${String(adminId || '')},
                ${String(adminEmail || '')},
                ${String(action || '').slice(0, 80)},
                ${String(targetCafeSlug || '').slice(0, 60)},
                ${String(ip || '').slice(0, 64)},
                ${String(details || '').slice(0, 240)}
            )
        `;
    } catch (err) {
        console.error('Platform audit insert error:', err instanceof Error ? err.message : 'unknown');
    }
}
