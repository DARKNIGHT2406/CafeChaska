import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { ensureSchema, getSql } from '@/lib/db';
import { recordCafeAudit } from '@/lib/auditLog';
import {
    checkPersistentRateLimit,
    clearPersistentRateLimit,
    getClientIp,
    getPersistentRateLimitCount,
    incrementPersistentRateLimit,
} from '@/lib/rateLimit';
import { attachAuthCookie, signCafeToken } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const DUMMY_BCRYPT_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEeO7e1nT1X9kS6N1H3M5R7T9W1Y3Z5a7b9';
const LOGIN_WINDOW_MS = 15 * 60_000;
const MAX_CAFE_IP_FAILS = 10;
const MAX_IP_FAILS = 40;
const PROGRESSIVE_DELAY_THRESHOLD = 5;
const MAX_PROGRESSIVE_DELAY_MS = 2000;

function isMissingTableError(err) {
    const code = err?.code;
    const msg = String(err?.message || '').toLowerCase();
    return code === '42P01' || (msg.includes('relation') && msg.includes('does not exist'));
}

export async function POST(request) {
    try {
        const body = await request.json().catch(() => ({}));
        const { cafeId, username, password } = body;
        if (!cafeId || !password) {
            return NextResponse.json({ message: 'Cafe ID and password are required' }, { status: 400 });
        }

        const trimmedCafeId = String(cafeId).trim();
        const normalizedUsername = String(username || '').trim().toLowerCase() || 'owner';
        const rateIdentifier = normalizedUsername === 'owner'
            ? trimmedCafeId
            : `${trimmedCafeId}:${normalizedUsername}`;
        const ip = getClientIp(request);

        await ensureSchema();
        const sql = getSql();

        const cafeIpOpts = {
            keyPrefix: 'login-cafe-ip',
            identifier: rateIdentifier,
            includeIp: true,
            maxRequests: MAX_CAFE_IP_FAILS,
            windowMs: LOGIN_WINDOW_MS,
        };
        const ipOpts = {
            keyPrefix: 'login-ip',
            includeIp: true,
            maxRequests: MAX_IP_FAILS,
            windowMs: LOGIN_WINDOW_MS,
        };
        const cafeDistOpts = {
            keyPrefix: 'login-cafe-dist',
            identifier: rateIdentifier,
            includeIp: false,
            windowMs: LOGIN_WINDOW_MS,
        };

        const limited =
            (await checkPersistentRateLimit(sql, request, cafeIpOpts)) ||
            (await checkPersistentRateLimit(sql, request, ipOpts));
        if (limited) return limited;

        const distFails = await getPersistentRateLimitCount(sql, request, cafeDistOpts);
        if (distFails >= PROGRESSIVE_DELAY_THRESHOLD) {
            const delayMs = Math.min(MAX_PROGRESSIVE_DELAY_MS, (distFails - PROGRESSIVE_DELAY_THRESHOLD + 1) * 200);
            await new Promise((resolve) => setTimeout(resolve, delayMs));
        }

        let matchedUser = null;
        let matchedCafe = null;
        let cafeUsersAvailable = true;

        try {
            let userRows;
            try {
                userRows = await sql`
                    SELECT u.id, u.cafe_id, u.name, u.username, u.email, u.email_verified_at, u.password_hash, u.role,
                           u.is_active, u.must_change_password, u.temp_password_expires_at,
                           COALESCE(u.email_verification_required, false) AS email_verification_required,
                           COALESCE(u.token_version, 1) AS token_version,
                           c.id AS cafe_row_id, c.slug AS cafe_slug, c.name AS cafe_name, c.logo_url, c.theme
                    FROM cafe_users u
                    JOIN cafes c ON c.slug = u.cafe_id
                    WHERE u.cafe_id = ${trimmedCafeId} AND u.username = ${normalizedUsername}
                    LIMIT 1
                `;
            } catch (colErr) {
                if (colErr?.code === '42703') {
                    userRows = await sql`
                        SELECT u.id, u.cafe_id, u.name, u.username, u.email, u.password_hash, u.role,
                               u.is_active, u.must_change_password, COALESCE(u.token_version, 1) AS token_version,
                               c.id AS cafe_row_id, c.slug AS cafe_slug, c.name AS cafe_name, c.logo_url, c.theme
                        FROM cafe_users u
                        JOIN cafes c ON c.slug = u.cafe_id
                        WHERE u.cafe_id = ${trimmedCafeId} AND u.username = ${normalizedUsername}
                        LIMIT 1
                    `;
                } else {
                    throw colErr;
                }
            }
            if (userRows.length > 0) {
                const row = userRows[0];
                matchedCafe = {
                    id: row.cafe_row_id,
                    slug: row.cafe_slug,
                    name: row.cafe_name || row.cafe_slug,
                    logo_url: row.logo_url || null,
                    theme: row.theme || 'japandi',
                    token_version: Number(row.token_version),
                };
                matchedUser = {
                    id: row.id,
                    cafeId: row.cafe_id,
                    name: row.name,
                    username: row.username,
                    email: row.email || null,
                    passwordHash: row.password_hash,
                    role: row.role,
                    isActive: row.is_active !== false,
                    mustChangePassword: Boolean(row.must_change_password),
                    tempPasswordExpiresAt: row.temp_password_expires_at || null,
                    emailVerificationRequired: Boolean(row.email_verification_required && !row.email_verified_at),
                    tokenVersion: Number(row.token_version),
                };
            }
        } catch (err) {
            if (isMissingTableError(err)) {
                cafeUsersAvailable = false;
            } else {
                throw err;
            }
        }

        // Backward-compatible owner fallback before migration 003 backfill or in legacy mock tests
        if (!matchedUser && normalizedUsername === 'owner') {
            const rows = await sql`
                SELECT id, slug, name, logo_url, password, theme, COALESCE(token_version, 1) AS token_version
                FROM cafes
                WHERE slug = ${trimmedCafeId}
                LIMIT 1
            `;
            if (rows.length > 0) {
                const c = rows[0];
                matchedCafe = {
                    id: c.id,
                    slug: c.slug,
                    name: c.name || c.slug,
                    logo_url: c.logo_url || null,
                    theme: c.theme || 'japandi',
                    token_version: Number(c.token_version),
                };
                matchedUser = {
                    id: `owner-${c.slug}`,
                    cafeId: c.slug,
                    name: c.name || c.slug,
                    username: 'owner',
                    email: null,
                    passwordHash: c.password,
                    role: 'owner',
                    isActive: true,
                    mustChangePassword: false,
                    tokenVersion: Number(c.token_version),
                    fromLegacyFallback: true,
                };
            }
        }

        const canCompare = Boolean(matchedUser && matchedUser.isActive);
        const isMatch = canCompare
            ? await bcrypt.compare(String(password), matchedUser.passwordHash)
            : await bcrypt.compare(String(password), DUMMY_BCRYPT_HASH).then(() => false);

        if (!matchedUser || !matchedUser.isActive || !isMatch) {
            await Promise.all([
                incrementPersistentRateLimit(sql, request, cafeIpOpts),
                incrementPersistentRateLimit(sql, request, ipOpts),
                incrementPersistentRateLimit(sql, request, cafeDistOpts),
                ...(matchedCafe && cafeUsersAvailable
                    ? [
                        recordCafeAudit(sql, {
                            cafeSlug: matchedCafe.slug,
                            actorUserId: matchedUser?.id || '',
                            actorName: matchedUser?.name || normalizedUsername,
                            actorRole: matchedUser?.role || 'unknown',
                            action: 'login_failed',
                            targetType: 'cafe_user',
                            targetId: matchedUser?.id || normalizedUsername,
                            ip,
                            details: !matchedUser
                                ? `username=${normalizedUsername};reason=not_found`
                                : !matchedUser.isActive
                                    ? `username=${normalizedUsername};reason=inactive`
                                    : `username=${normalizedUsername};reason=bad_password`,
                        }),
                    ]
                    : []),
            ]);
            return NextResponse.json({ message: 'Invalid Cafe ID or password' }, { status: 401 });
        }

        if (matchedUser.mustChangePassword && matchedUser.tempPasswordExpiresAt) {
            const expMs = new Date(matchedUser.tempPasswordExpiresAt).getTime();
            if (!Number.isNaN(expMs) && expMs <= Date.now()) {
                await recordCafeAudit(sql, {
                    cafeSlug: matchedCafe.slug,
                    actorUserId: matchedUser.id,
                    actorName: matchedUser.username,
                    actorRole: matchedUser.role,
                    action: 'login_temp_password_expired',
                    targetType: 'cafe_user',
                    targetId: matchedUser.id,
                    ip,
                });
                return NextResponse.json(
                    {
                        message: 'Temporary password has expired. Ask your platform administrator to issue a new temporary password or use Forgot Password.',
                        code: 'TEMP_PASSWORD_EXPIRED',
                    },
                    { status: 401 }
                );
            }
        }

        if (matchedUser.fromLegacyFallback && cafeUsersAvailable) {
            await sql`
                INSERT INTO cafe_users (
                    id, cafe_id, name, username, email, password_hash, role,
                    is_active, must_change_password, token_version
                )
                VALUES (
                    ${matchedUser.id}, ${matchedCafe.slug}, ${matchedUser.name}, 'owner', NULL,
                    ${matchedUser.passwordHash}, 'owner', true, false, ${matchedUser.tokenVersion}
                )
                ON CONFLICT (cafe_id, username) DO NOTHING
            `.catch(() => {});
        }

        await Promise.all([
            clearPersistentRateLimit(sql, request, cafeIpOpts),
            clearPersistentRateLimit(sql, request, cafeDistOpts),
            ...(cafeUsersAvailable
                ? [
                    sql`
                        UPDATE cafe_users
                        SET last_login_at = NOW()
                        WHERE id = ${matchedUser.id} AND cafe_id = ${matchedCafe.slug}
                    `.catch(() => {}),
                ]
                : []),
        ]);

        const token = signCafeToken(matchedCafe, matchedUser);
        const logoUrl = matchedCafe.logo_url || null;
        const response = NextResponse.json({
            cafe: {
                id: matchedCafe.id,
                slug: matchedCafe.slug,
                name: matchedCafe.name || matchedCafe.slug,
                logoUrl,
                logo_url: logoUrl,
                theme: matchedCafe.theme || 'japandi',
            },
            user: {
                id: matchedUser.id,
                name: matchedUser.name,
                username: matchedUser.username,
                role: matchedUser.role,
                mustChangePassword: matchedUser.mustChangePassword,
                emailVerificationRequired: Boolean(matchedUser.emailVerificationRequired),
            },
        });
        return attachAuthCookie(response, token, request);
    } catch (err) {
        captureServerError({ err, route: '/api/auth/login', message: 'Login Error' });
        return NextResponse.json({ message: 'Login failed' }, { status: 500 });
    }
}
