import jwt from 'jsonwebtoken';
import { NextResponse } from 'next/server';

export function getJwtSecret() {
    const secret = process.env.JWT_SECRET;
    if (!secret || secret.trim().length < 16) {
        console.error('CRITICAL: JWT_SECRET environment variable is missing or too short (min 16 chars)');
        throw new Error('Server authentication is not configured');
    }
    return secret;
}

export function signCafeToken(cafe) {
    return jwt.sign(
        { cafe: { id: cafe.id, slug: cafe.slug } },
        getJwtSecret(),
        { expiresIn: '1d' }
    );
}

export function verifyJwtToken(token) {
    return jwt.verify(token, getJwtSecret());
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

export function requireCafeAdmin(request, expectedCafeId) {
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

    try {
        const decoded = jwt.verify(token, secret);
        const cafe = decoded && decoded.cafe;
        if (!cafe || !cafe.slug) {
            return { errorResponse: NextResponse.json({ message: 'Invalid auth token' }, { status: 401 }) };
        }

        if (expectedCafeId && cafe.slug !== expectedCafeId) {
            return { errorResponse: NextResponse.json({ message: 'Forbidden: cross-cafe access denied' }, { status: 403 }) };
        }

        return { cafe };
    } catch {
        return { errorResponse: NextResponse.json({ message: 'Invalid or expired token' }, { status: 401 }) };
    }
}
