import jwt from 'jsonwebtoken';
import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { ensureSchema, getSql } from '@/lib/db';
import { isTotpEncryptionConfigured } from '@/lib/platformTotp';

export const PLATFORM_COOKIE_NAME = 'platform_token';
export const PLATFORM_2FA_PENDING_COOKIE = 'platform_2fa_pending';
const PLATFORM_TOKEN_TTL = '4h';
const PLATFORM_2FA_PENDING_TTL = '5m';
const PURPOSE_SESSION = 'superadmin_session';
const PURPOSE_2FA_PENDING = 'superadmin_2fa_pending';

export type PlatformRole = 'super_admin' | 'support';

export function normalizePlatformRole(raw: unknown): PlatformRole {
    return raw === 'support' ? 'support' : 'super_admin';
}

let warnedShortPlatformJwtSecret = false;

export function getPlatformJwtSecret(): string {
    const secret = process.env.PLATFORM_JWT_SECRET;
    if (!secret || secret.trim().length < 16) {
        throw new Error('PLATFORM_JWT_SECRET is missing or too short (minimum 16 characters required)');
    }
    if (secret.trim().length < 32 && !warnedShortPlatformJwtSecret) {
        warnedShortPlatformJwtSecret = true;
        console.warn('SECURITY WARNING: PLATFORM_JWT_SECRET is shorter than 32 characters; rotate to a 32+ character secret.');
    }
    return secret;
}

export function signPlatformToken(admin: {
    id: string;
    email: string;
    name: string;
    role?: PlatformRole;
    tokenVersion?: number;
}): string {
    const tokenVersion = Number.isInteger(admin.tokenVersion) ? Number(admin.tokenVersion) : 1;
    const role = normalizePlatformRole(admin.role);
    return jwt.sign(
        {
            scope: 'platform',
            purpose: PURPOSE_SESSION,
            adminId: admin.id,
            email: admin.email,
            name: admin.name,
            role,
            tokenVersion,
        },
        getPlatformJwtSecret(),
        { expiresIn: PLATFORM_TOKEN_TTL }
    );
}

export function signPlatformPending2faToken(admin: {
    id: string;
    email: string;
    name: string;
    tokenVersion?: number;
}): string {
    const tokenVersion = Number.isInteger(admin.tokenVersion) ? Number(admin.tokenVersion) : 1;
    return jwt.sign(
        {
            scope: 'platform_preauth',
            purpose: PURPOSE_2FA_PENDING,
            adminId: admin.id,
            email: admin.email,
            name: admin.name,
            tokenVersion,
        },
        getPlatformJwtSecret(),
        { expiresIn: PLATFORM_2FA_PENDING_TTL }
    );
}

export function verifyPlatformJwtToken(token: string) {
    return jwt.verify(token, getPlatformJwtSecret());
}

export function extractCookieFromRequest(request: Request, cookieName: string): string | null {
    const cookieHeader = request.headers.get('cookie') || '';
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        const key = part.slice(0, idx).trim();
        if (key === cookieName) {
            try {
                return decodeURIComponent(part.slice(idx + 1).trim());
            } catch {
                return part.slice(idx + 1).trim();
            }
        }
    }
    return null;
}

export function extractPlatformTokenFromRequest(request: Request): string | null {
    return extractCookieFromRequest(request, PLATFORM_COOKIE_NAME);
}

export function extractPending2faTokenFromRequest(request: Request): string | null {
    return extractCookieFromRequest(request, PLATFORM_2FA_PENDING_COOKIE);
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
    const secure = shouldUseSecureCookie(request);
    response.cookies.set(PLATFORM_COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure,
        path: '/',
        maxAge: 4 * 60 * 60,
    });
    // Ensure any stale pending 2FA cookie is cleared once full session is issued
    response.cookies.set(PLATFORM_2FA_PENDING_COOKIE, '', {
        httpOnly: true,
        sameSite: 'lax',
        secure,
        path: '/',
        maxAge: 0,
    });
    return response;
}

export function attachPlatformPending2faCookie(response: NextResponse, token: string, request: Request) {
    const secure = shouldUseSecureCookie(request);
    response.cookies.set(PLATFORM_2FA_PENDING_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure,
        path: '/',
        maxAge: 5 * 60,
    });
    // Never leave a prior full session cookie alongside a pending 2FA challenge
    response.cookies.set(PLATFORM_COOKIE_NAME, '', {
        httpOnly: true,
        sameSite: 'lax',
        secure,
        path: '/',
        maxAge: 0,
    });
    return response;
}

export function clearPlatformCookie(response: NextResponse, request: Request) {
    const secure = shouldUseSecureCookie(request);
    response.cookies.set(PLATFORM_COOKIE_NAME, '', {
        httpOnly: true,
        sameSite: 'lax',
        secure,
        path: '/',
        maxAge: 0,
    });
    response.cookies.set(PLATFORM_2FA_PENDING_COOKIE, '', {
        httpOnly: true,
        sameSite: 'lax',
        secure,
        path: '/',
        maxAge: 0,
    });
    return response;
}

async function verifyLivePlatformAdmin(token: string) {
    const decoded = verifyPlatformJwtToken(token) as Record<string, unknown>;
    if (
        decoded?.scope !== 'platform' ||
        (decoded?.purpose !== undefined && decoded?.purpose !== PURPOSE_SESSION) ||
        typeof decoded?.adminId !== 'string' ||
        !decoded.adminId
    ) {
        return { errorResponse: NextResponse.json({ message: 'Invalid platform token' }, { status: 401 }) };
    }
    const tokenVersion = Number.isInteger(decoded?.tokenVersion) ? Number(decoded.tokenVersion) : 1;

    await ensureSchema();
    const sql = getSql();

    let totpSchemaReady = true;
    let roleSchemaReady = true;
    let rows;
    try {
        rows = await sql`
            SELECT
                id,
                email,
                name,
                is_active,
                COALESCE(token_version, 1) AS token_version,
                COALESCE(totp_enabled, false) AS totp_enabled,
                totp_enabled_at,
                COALESCE(role, 'super_admin') AS role
            FROM platform_admins
            WHERE id = ${decoded.adminId}
            LIMIT 1
        `;
    } catch (err: unknown) {
        const pgErr = err as { code?: string };
        if (pgErr?.code !== '42703') throw err;
        roleSchemaReady = false;
        try {
            // Pre-migration 016 fallback (014 applied, no role column yet -> treat existing admins as super_admin)
            rows = await sql`
                SELECT
                    id,
                    email,
                    name,
                    is_active,
                    COALESCE(token_version, 1) AS token_version,
                    COALESCE(totp_enabled, false) AS totp_enabled,
                    totp_enabled_at
                FROM platform_admins
                WHERE id = ${decoded.adminId}
                LIMIT 1
            `;
        } catch (err2: unknown) {
            const pgErr2 = err2 as { code?: string };
            if (pgErr2?.code !== '42703') throw err2;
            totpSchemaReady = false;
            rows = await sql`
                SELECT id, email, name, is_active, COALESCE(token_version, 1) AS token_version
                FROM platform_admins
                WHERE id = ${decoded.adminId}
                LIMIT 1
            `;
        }
    }

    if (rows.length === 0) {
        return { errorResponse: NextResponse.json({ message: 'Platform account not found' }, { status: 401 }) };
    }
    const admin = rows[0];
    if (admin.is_active === false || Number(admin.token_version) !== tokenVersion) {
        return { errorResponse: NextResponse.json({ message: 'Platform session expired' }, { status: 401 }) };
    }

    const totpEnabled = Boolean(admin.totp_enabled);
    if (totpEnabled && !isTotpEncryptionConfigured()) {
        return {
            errorResponse: NextResponse.json(
                { message: 'Two-factor authentication configuration error' },
                { status: 503 }
            ),
        };
    }

    return {
        admin: {
            id: String(admin.id),
            email: String(admin.email),
            name: String(admin.name || 'Platform Admin'),
            role: normalizePlatformRole(admin.role),
            roleSchemaReady,
            tokenVersion: Number(admin.token_version),
            totpEnabled,
            totpEnabledAt: admin.totp_enabled_at || null,
            totpSchemaReady,
        },
    };
}

export async function requirePlatformAdmin(
    request: Request,
    options?: { allowedRoles?: readonly PlatformRole[] }
) {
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
        const result = await verifyLivePlatformAdmin(token);
        if (result.errorResponse || !result.admin) {
            return result;
        }
        if (options?.allowedRoles && !options.allowedRoles.includes(result.admin.role)) {
            return {
                errorResponse: NextResponse.json(
                    { message: 'Forbidden: super_admin role is required for this action' },
                    { status: 403 }
                ),
            };
        }
        return result;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.name : '';
        if (msg === 'JsonWebTokenError' || msg === 'TokenExpiredError' || msg === 'NotBeforeError') {
            return { errorResponse: NextResponse.json({ message: 'Invalid or expired platform token' }, { status: 401 }) };
        }
        return { errorResponse: NextResponse.json({ message: 'Platform authentication service unavailable' }, { status: 503 }) };
    }
}

export function requireSuperAdmin(request: Request) {
    return requirePlatformAdmin(request, { allowedRoles: ['super_admin'] });
}

export async function requirePlatformPending2fa(request: Request) {
    try {
        getPlatformJwtSecret();
    } catch {
        return { errorResponse: NextResponse.json({ message: 'Platform authentication is not configured' }, { status: 503 }) };
    }

    const token = extractPending2faTokenFromRequest(request);
    if (!token) {
        return { errorResponse: NextResponse.json({ message: 'Two-factor verification session required' }, { status: 401 }) };
    }

    try {
        const decoded = verifyPlatformJwtToken(token) as Record<string, unknown>;
        if (
            decoded?.scope !== 'platform_preauth' ||
            decoded?.purpose !== PURPOSE_2FA_PENDING ||
            typeof decoded?.adminId !== 'string' ||
            !decoded.adminId
        ) {
            return { errorResponse: NextResponse.json({ message: 'Invalid two-factor verification token' }, { status: 401 }) };
        }

        const tokenVersion = Number.isInteger(decoded?.tokenVersion) ? Number(decoded.tokenVersion) : 1;
        await ensureSchema();
        const sql = getSql();
        let rows;
        try {
            rows = await sql`
                SELECT
                    id,
                    email,
                    name,
                    COALESCE(role, 'super_admin') AS role,
                    is_active,
                    COALESCE(token_version, 1) AS token_version,
                    COALESCE(totp_enabled, false) AS totp_enabled,
                    totp_secret_enc,
                    totp_last_used_step
                FROM platform_admins
                WHERE id = ${decoded.adminId}
                LIMIT 1
            `;
        } catch (err: unknown) {
            const pgErr = err as { code?: string };
            if (pgErr?.code !== '42703') throw err;
            rows = await sql`
                SELECT
                    id,
                    email,
                    name,
                    is_active,
                    COALESCE(token_version, 1) AS token_version,
                    COALESCE(totp_enabled, false) AS totp_enabled,
                    totp_secret_enc,
                    totp_last_used_step
                FROM platform_admins
                WHERE id = ${decoded.adminId}
                LIMIT 1
            `;
        }
        if (rows.length === 0) {
            return { errorResponse: NextResponse.json({ message: 'Platform account not found' }, { status: 401 }) };
        }
        const row = rows[0];
        if (row.is_active === false || Number(row.token_version) !== tokenVersion) {
            return { errorResponse: NextResponse.json({ message: 'Two-factor verification session expired' }, { status: 401 }) };
        }
        if (!row.totp_enabled || !row.totp_secret_enc) {
            return { errorResponse: NextResponse.json({ message: 'Two-factor authentication is not active on this account' }, { status: 401 }) };
        }

        return {
            admin: {
                id: String(row.id),
                email: String(row.email),
                name: String(row.name || 'Platform Admin'),
                role: normalizePlatformRole(row.role),
                tokenVersion: Number(row.token_version),
                totpSecretEnc: String(row.totp_secret_enc),
                totpLastUsedStep: row.totp_last_used_step !== null && row.totp_last_used_step !== undefined
                    ? Number(row.totp_last_used_step)
                    : null,
            },
        };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.name : '';
        if (msg === 'JsonWebTokenError' || msg === 'TokenExpiredError' || msg === 'NotBeforeError') {
            return { errorResponse: NextResponse.json({ message: 'Two-factor verification session expired' }, { status: 401 }) };
        }
        return { errorResponse: NextResponse.json({ message: 'Platform two-factor service unavailable' }, { status: 503 }) };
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

export type PlatformAuditEntry = {
    adminId?: string;
    adminEmail?: string;
    action: string;
    targetCafeSlug?: string;
    ip?: string;
    details?: string;
    beforeState?: Record<string, unknown> | null;
    afterState?: Record<string, unknown> | null;
    revertsLogId?: string | null;
};

/**
 * Strict transactional audit log helper for `sql.transaction((tx) => [...])`.
 * Throws on any database/trigger failure so the enclosing transaction rolls back cleanly.
 */
export function writePlatformAuditLogTx(
    tx: (strings: TemplateStringsArray, ...values: unknown[]) => unknown,
    {
        adminId = '',
        adminEmail = '',
        action,
        targetCafeSlug = '',
        ip = '',
        details = '',
        beforeState = null,
        afterState = null,
        revertsLogId = null,
    }: PlatformAuditEntry
) {
    if (!action || !String(action).trim()) {
        throw new Error('Platform audit action is required');
    }
    const beforeJson = beforeState === null || beforeState === undefined ? null : JSON.stringify(beforeState);
    const afterJson = afterState === null || afterState === undefined ? null : JSON.stringify(afterState);
    return tx`
        INSERT INTO platform_audit_logs (
            id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state, reverts_log_id
        )
        VALUES (
            ${crypto.randomUUID()},
            ${String(adminId || '')},
            ${String(adminEmail || '')},
            ${String(action).slice(0, 80)},
            ${String(targetCafeSlug || '').slice(0, 60)},
            ${String(ip || '').slice(0, 64)},
            ${String(details || '').slice(0, 240)},
            ${beforeJson}::jsonb,
            ${afterJson}::jsonb,
            ${revertsLogId || null}
        )
        RETURNING id
    `;
}

/**
 * Strict standalone audit insert that throws on failure (never swallows errors).
 * Automatically omits 014 columns only if migration 014 has not run yet (`42703`) when no structured state was supplied.
 */
export async function recordStrictPlatformAudit(
    sql: ReturnType<typeof getSql>,
    {
        adminId = '',
        adminEmail = '',
        action,
        targetCafeSlug = '',
        ip = '',
        details = '',
        beforeState = null,
        afterState = null,
        revertsLogId = null,
    }: PlatformAuditEntry
) {
    if (!action || !String(action).trim()) {
        throw new Error('Platform audit action is required');
    }
    const id = crypto.randomUUID();
    const beforeJson = beforeState === null || beforeState === undefined ? null : JSON.stringify(beforeState);
    const afterJson = afterState === null || afterState === undefined ? null : JSON.stringify(afterState);

    try {
        await sql`
            INSERT INTO platform_audit_logs (
                id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state, reverts_log_id
            )
            VALUES (
                ${id},
                ${String(adminId || '')},
                ${String(adminEmail || '')},
                ${String(action).slice(0, 80)},
                ${String(targetCafeSlug || '').slice(0, 60)},
                ${String(ip || '').slice(0, 64)},
                ${String(details || '').slice(0, 240)},
                ${beforeJson}::jsonb,
                ${afterJson}::jsonb,
                ${revertsLogId || null}
            )
        `;
        return id;
    } catch (err: unknown) {
        const pgErr = err as { code?: string };
        if (pgErr?.code === '42703' && beforeJson === null && afterJson === null && !revertsLogId) {
            await sql`
                INSERT INTO platform_audit_logs (id, admin_id, admin_email, action, target_cafe_slug, ip, details)
                VALUES (
                    ${id},
                    ${String(adminId || '')},
                    ${String(adminEmail || '')},
                    ${String(action).slice(0, 80)},
                    ${String(targetCafeSlug || '').slice(0, 60)},
                    ${String(ip || '').slice(0, 64)},
                    ${String(details || '').slice(0, 240)}
                )
            `;
            return id;
        }
        throw err;
    }
}

export async function recordPlatformAudit(
    sql: ReturnType<typeof getSql>,
    entry: PlatformAuditEntry
) {
    try {
        await recordStrictPlatformAudit(sql, entry);
    } catch (err) {
        console.error('Platform audit insert error:', err instanceof Error ? err.message : 'unknown');
    }
}
