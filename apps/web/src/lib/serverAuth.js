import jwt from 'jsonwebtoken';
import { NextResponse } from 'next/server';

const JWT_SECRET = () => process.env.JWT_SECRET || 'supersecret';

export function signCafeToken(cafe) {
    return jwt.sign(
        { cafe: { id: cafe.id, slug: cafe.slug } },
        JWT_SECRET(),
        { expiresIn: '1d' }
    );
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
    const token = extractTokenFromRequest(request);
    if (!token) {
        return { errorResponse: NextResponse.json({ message: 'Authentication required' }, { status: 401 }) };
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET());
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
