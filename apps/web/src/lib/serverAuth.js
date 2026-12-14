import jwt from 'jsonwebtoken';
import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';

export function getJwtSecret() {
    const secret = process.env.JWT_SECRET;
    if (!secret || secret.trim().length < 16) {
        console.error('CRITICAL: JWT_SECRET environment variable is missing or too short (min 16 chars)');
        throw new Error('Server authentication is not configured');
    }
    return secret;
}

export function signCafeToken(cafe) {
    const rawVersion = cafe?.tokenVersion ?? cafe?.token_version;
    const tokenVersion = Number.isInteger(Number(rawVersion)) && Number(rawVersion) >= 1
        ? Number(rawVersion)
        : 1;
    return jwt.sign(
        { cafe: { id: cafe.id, slug: cafe.slug, tokenVersion } },
        getJwtSecret(),
        { expiresIn: '1d' }
    );
}

export function verifyJwtToken(token) {
    return jwt.verify(token, getJwtSecret());
}

export function getTokenVersionFromPayload(decoded) {
    const raw = decoded?.cafe?.tokenVersion;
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

export async function requireCafeAdmin(request, expectedCafeId) {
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

    let cafe;
    let tokenVersion;
    try {
        const decoded = jwt.verify(token, secret);
        cafe = decoded && decoded.cafe;
        tokenVersion = getTokenVersionFromPayload(decoded);
        if (!cafe || !cafe.slug || tokenVersion === null) {
            return { errorResponse: NextResponse.json({ message: 'Invalid auth token' }, { status: 401 }) };
        }

        if (expectedCafeId && cafe.slug !== expectedCafeId) {
            return { errorResponse: NextResponse.json({ message: 'Forbidden: cross-cafe access denied' }, { status: 403 }) };
        }
    } catch {
        return { errorResponse: NextResponse.json({ message: 'Invalid or expired token' }, { status: 401 }) };
    }

    // Fail closed: require live token_version match in database
    try {
        await ensureSchema();
        const sql = getSql();
        const rows = await sql`
            SELECT COALESCE(token_version, 1) AS token_version
            FROM cafes
            WHERE slug = ${cafe.slug}
            LIMIT 1
        `;
        if (rows.length === 0) {
            return { errorResponse: NextResponse.json({ message: 'Invalid auth token' }, { status: 401 }) };
        }
        if (Number(rows[0].token_version) !== tokenVersion) {
            return { errorResponse: NextResponse.json({ message: 'Session expired. Please sign in again.' }, { status: 401 }) };
        }

        return { cafe: { ...cafe, tokenVersion } };
    } catch (err) {
        console.error('Session token_version check failed:', err);
        return { errorResponse: NextResponse.json({ message: 'Authentication service unavailable' }, { status: 503 }) };
    }
}
