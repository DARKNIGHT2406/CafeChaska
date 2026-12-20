import jwt from 'jsonwebtoken';
import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { hasPermission, normalizeRole } from '@/lib/permissions';

export function getJwtSecret() {
    const secret = process.env.JWT_SECRET;
    if (!secret || secret.trim().length < 16) {
        console.error('CRITICAL: JWT_SECRET environment variable is missing or too short (min 16 chars)');
        throw new Error('Server authentication is not configured');
    }
    return secret;
}

export function signCafeToken(cafe, user = null) {
    const rawVersion = user?.tokenVersion ?? user?.token_version ?? cafe?.tokenVersion ?? cafe?.token_version;
    const tokenVersion = Number.isInteger(Number(rawVersion)) && Number(rawVersion) >= 1
        ? Number(rawVersion)
        : 1;
    const role = normalizeRole(user?.role) || 'owner';
    const userId = user?.id || `owner-${cafe.slug}`;
    const displayName = user?.name || cafe?.name || cafe.slug;

    return jwt.sign(
        {
            userId,
            role,
            cafeSlug: cafe.slug,
            tokenVersion,
            name: displayName,
            cafe: { id: cafe.id, slug: cafe.slug, tokenVersion },
        },
        getJwtSecret(),
        { expiresIn: '1d' }
    );
}

export function verifyJwtToken(token) {
    return jwt.verify(token, getJwtSecret());
}

export function getTokenVersionFromPayload(decoded) {
    const raw = decoded?.tokenVersion ?? decoded?.cafe?.tokenVersion;
    if (raw === undefined || raw === null) return 1;
    const num = Number(raw);
    return Number.isInteger(num) && num >= 1 ? num : null;
}

function isHttpsRequest(request) {
    const forwardedProto = request?.headers?.get?.('x-forwarded-proto');
    if (forwardedProto) return forwardedProto.split(',')[0].trim() === 'https';
    if (typeof request?.url === 'string' && request.url.startsWith('https://')) return true;
    return process.env.VERCEL === '1';
}

export function attachAuthCookie(response, token, request) {
    response.cookies.set('token', token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isHttpsRequest(request),
        path: '/',
        maxAge: 60 * 60 * 24,
    });
    return response;
}

export function clearAuthCookie(response, request) {
    response.cookies.set('token', '', {
        httpOnly: true,
        sameSite: 'lax',
        secure: isHttpsRequest(request),
        path: '/',
        maxAge: 0,
    });
    return response;
}

function addWwwVariantOrigins(set, originStr) {
    if (!originStr) return;
    try {
        const parsed = new URL(originStr);
        set.add(parsed.origin);
        if (parsed.hostname.startsWith('www.')) {
            const apex = new URL(parsed.origin);
            apex.hostname = parsed.hostname.slice(4);
            set.add(apex.origin);
        } else if (!parsed.hostname.includes('localhost') && !/^\d+\.\d+\.\d+\.\d+$/.test(parsed.hostname)) {
            const withWww = new URL(parsed.origin);
            withWww.hostname = `www.${parsed.hostname}`;
            set.add(withWww.origin);
        }
    } catch {
        // Ignore invalid origin strings
    }
}

function getExpectedOrigins(request) {
    const allowed = new Set();
    if (process.env.FRONTEND_URL) {
        addWwwVariantOrigins(allowed, process.env.FRONTEND_URL);
        if (allowed.size > 0) return allowed;
    }
    const rawHost = request.headers.get('x-forwarded-host') || request.headers.get('host');
    const host = rawHost ? rawHost.split(',')[0].trim() : '';
    if (!host) return allowed;
    const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
        || (isHttpsRequest(request) ? 'https' : 'http');
    addWwwVariantOrigins(allowed, `${proto}://${host}`);
    return allowed;
}

export function verifySameOrigin(request) {
    const secFetchSite = request.headers.get('sec-fetch-site');
    if (secFetchSite && secFetchSite.toLowerCase() === 'cross-site') {
        return NextResponse.json({ message: 'Forbidden: cross-origin request rejected' }, { status: 403 });
    }

    const expectedOrigins = getExpectedOrigins(request);
    const originHeader = request.headers.get('origin');
    if (originHeader) {
        try {
            const parsedOrigin = new URL(originHeader).origin;
            if (expectedOrigins.size === 0 || !expectedOrigins.has(parsedOrigin)) {
                return NextResponse.json({ message: 'Forbidden: cross-origin request rejected' }, { status: 403 });
            }
        } catch {
            return NextResponse.json({ message: 'Forbidden: invalid Origin header' }, { status: 403 });
        }
    }

    const refererHeader = request.headers.get('referer');
    if (!originHeader && !refererHeader) {
        return NextResponse.json({ message: 'Forbidden: Origin or Referer header is required' }, { status: 403 });
    }
    if (!originHeader && refererHeader && expectedOrigins.size > 0) {
        try {
            if (!expectedOrigins.has(new URL(refererHeader).origin)) {
                return NextResponse.json({ message: 'Forbidden: cross-origin request rejected' }, { status: 403 });
            }
        } catch {
            return NextResponse.json({ message: 'Forbidden: invalid Referer header' }, { status: 403 });
        }
    }

    return null;
}

export function extractTokenFromRequest(request) {
    const authHeader = request.headers.get('authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
        return authHeader.slice(7).trim();
    }

    const cookieToken = request.cookies?.get?.('token')?.value;
    if (cookieToken) {
        return cookieToken;
    }

    const rawCookie = request.headers.get('cookie');
    if (rawCookie) {
        for (const pair of rawCookie.split(';')) {
            const idx = pair.indexOf('=');
            if (idx === -1) continue;
            if (pair.slice(0, idx).trim() === 'token') {
                return decodeURIComponent(pair.slice(idx + 1).trim());
            }
        }
    }

    return null;
}

function isMissingTableError(err) {
    const code = err?.code;
    const msg = String(err?.message || '').toLowerCase();
    return code === '42P01' || (msg.includes('relation') && msg.includes('does not exist'));
}

export async function requireAuth(request, { cafeId, permission, role, allowMustChangePassword = false, allowUnverifiedEmail = false } = {}) {
    let secret;
    try {
        secret = getJwtSecret();
    } catch {
        return { errorResponse: NextResponse.json({ message: 'Server authentication is not configured' }, { status: 500 }) };
    }

    const token = extractTokenFromRequest(request);
    if (!token) {
        return { errorResponse: NextResponse.json({ message: 'Authentication required' }, { status: 401 }) };
    }

    let decoded;
    let cafeSlug;
    let tokenRole;
    let userId;
    let tokenVersion;
    try {
        decoded = jwt.verify(token, secret);
        if (decoded?.scope === 'platform') {
            return { errorResponse: NextResponse.json({ message: 'Invalid auth token' }, { status: 401 }) };
        }
        cafeSlug = decoded?.cafeSlug || decoded?.cafe?.slug || '';
        tokenRole = normalizeRole(decoded?.role || 'owner');
        userId = decoded?.userId || (cafeSlug ? `owner-${cafeSlug}` : '');
        tokenVersion = getTokenVersionFromPayload(decoded);
        if (!cafeSlug || !tokenRole || !userId || tokenVersion === null) {
            return { errorResponse: NextResponse.json({ message: 'Invalid auth token' }, { status: 401 }) };
        }

        if (cafeId && cafeSlug !== cafeId) {
            return { errorResponse: NextResponse.json({ message: 'Forbidden: cross-cafe access denied' }, { status: 403 }) };
        }
    } catch {
        return { errorResponse: NextResponse.json({ message: 'Invalid or expired token' }, { status: 401 }) };
    }

    // Fail closed: require live is_active, role, and token_version match in database
    try {
        await ensureSchema();
        const sql = getSql();

        let userRow = null;
        let cafeUsersMissing = false;

        try {
            const userRows = await sql`
                SELECT id, cafe_id, name, username, email, email_verified_at, phone, role,
                       is_active, must_change_password,
                       COALESCE(email_verification_required, false) AS email_verification_required,
                       COALESCE(token_version, 1) AS token_version
                FROM cafe_users
                WHERE id = ${userId} AND cafe_id = ${cafeSlug}
                LIMIT 1
            `;
            userRow = userRows[0] || null;
        } catch (err) {
            if (err?.code === '42703') {
                try {
                    const pre007Rows = await sql`
                        SELECT id, cafe_id, name, username, email, email_verified_at, phone, role,
                               is_active, must_change_password, COALESCE(token_version, 1) AS token_version
                        FROM cafe_users
                        WHERE id = ${userId} AND cafe_id = ${cafeSlug}
                        LIMIT 1
                    `;
                    userRow = pre007Rows[0] || null;
                } catch (err2) {
                    if (err2?.code === '42703') {
                        const pre004Rows = await sql`
                            SELECT id, cafe_id, name, username, email, role,
                                   is_active, must_change_password, COALESCE(token_version, 1) AS token_version
                            FROM cafe_users
                            WHERE id = ${userId} AND cafe_id = ${cafeSlug}
                            LIMIT 1
                        `;
                        userRow = pre004Rows[0] || null;
                    } else {
                        throw err2;
                    }
                }
            } else if (isMissingTableError(err)) {
                cafeUsersMissing = true;
            } else {
                throw err;
            }
        }

        let liveUser = null;
        if (userRow) {
            if (userRow.is_active === false) {
                return { errorResponse: NextResponse.json({ message: 'Account is deactivated. Contact your cafe owner.' }, { status: 401 }) };
            }
            if (Number(userRow.token_version) !== tokenVersion) {
                return { errorResponse: NextResponse.json({ message: 'Session expired. Please sign in again.' }, { status: 401 }) };
            }
            const liveRole = normalizeRole(userRow.role);
            if (!liveRole) {
                return { errorResponse: NextResponse.json({ message: 'Invalid user role' }, { status: 401 }) };
            }
            liveUser = {
                id: userRow.id,
                cafeId: userRow.cafe_id,
                name: userRow.name,
                username: userRow.username,
                email: userRow.email || null,
                emailVerified: Boolean(userRow.email_verified_at),
                emailVerificationRequired: Boolean(userRow.email_verification_required && !userRow.email_verified_at),
                phone: userRow.phone || '',
                role: liveRole,
                isActive: userRow.is_active !== false,
                mustChangePassword: Boolean(userRow.must_change_password),
                tokenVersion: Number(userRow.token_version),
            };
        } else if (
            tokenRole === 'owner' &&
            (cafeUsersMissing || !decoded?.userId || userId === `owner-${cafeSlug}`)
        ) {
            if (!cafeUsersMissing) {
                const existingOwner = await sql`
                    SELECT id FROM cafe_users
                    WHERE cafe_id = ${cafeSlug} AND username = 'owner'
                    LIMIT 1
                `;
                if (existingOwner.length > 0) {
                    return { errorResponse: NextResponse.json({ message: 'Invalid auth token' }, { status: 401 }) };
                }
            }
            // Backward-compatible owner fallback if migration 003 hasn't backfilled this cafe yet
            const rows = await sql`
                SELECT COALESCE(token_version, 1) AS token_version
                FROM cafes
                WHERE slug = ${cafeSlug}
                LIMIT 1
            `;
            if (rows.length === 0) {
                return { errorResponse: NextResponse.json({ message: 'Invalid auth token' }, { status: 401 }) };
            }
            if (Number(rows[0].token_version) !== tokenVersion) {
                return { errorResponse: NextResponse.json({ message: 'Session expired. Please sign in again.' }, { status: 401 }) };
            }
            liveUser = {
                id: `owner-${cafeSlug}`,
                cafeId: cafeSlug,
                name: decoded?.name || cafeSlug,
                username: 'owner',
                email: null,
                role: 'owner',
                isActive: true,
                mustChangePassword: false,
                tokenVersion: Number(rows[0].token_version),
            };
        } else {
            return { errorResponse: NextResponse.json({ message: 'Invalid auth token' }, { status: 401 }) };
        }

        if (liveUser.emailVerificationRequired && !allowUnverifiedEmail) {
            return {
                errorResponse: NextResponse.json(
                    {
                        message: 'Email verification required before accessing admin features',
                        emailVerificationRequired: true,
                    },
                    { status: 403 }
                ),
            };
        }

        if (liveUser.mustChangePassword && !allowMustChangePassword) {
            return {
                errorResponse: NextResponse.json(
                    { message: 'Password change required before continuing', mustChangePassword: true },
                    { status: 403 }
                ),
            };
        }

        if (role && liveUser.role !== role) {
            return { errorResponse: NextResponse.json({ message: 'Forbidden: insufficient permissions' }, { status: 403 }) };
        }

        if (permission && !hasPermission(liveUser.role, permission)) {
            return { errorResponse: NextResponse.json({ message: 'Forbidden: insufficient permissions' }, { status: 403 }) };
        }

        const cafe = {
            ...(decoded?.cafe || {}),
            id: decoded?.cafe?.id || cafeSlug,
            slug: cafeSlug,
            tokenVersion: liveUser.tokenVersion,
        };
        return { cafe, user: liveUser };
    } catch (err) {
        console.error('Session token_version check failed:', err);
        return { errorResponse: NextResponse.json({ message: 'Authentication service unavailable' }, { status: 503 }) };
    }
}

export async function requireCafeAdmin(request, expectedCafeId) {
    return requireAuth(request, { cafeId: expectedCafeId, role: 'owner' });
}
