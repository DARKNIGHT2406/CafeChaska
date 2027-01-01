import { NextResponse, userAgent } from 'next/server';

function base64UrlToUint8Array(base64Url) {
    const padded = base64Url.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(base64Url.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function decodeBase64UrlJson(segment) {
    const bytes = base64UrlToUint8Array(segment);
    return JSON.parse(new TextDecoder().decode(bytes));
}

async function verifyEdgeJwt(token) {
    const secret = process.env.JWT_SECRET;
    if (!secret || secret.trim().length < 16 || typeof token !== 'string') {
        return null;
    }

    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [headerPart, payloadPart, sigPart] = parts;
    const header = decodeBase64UrlJson(headerPart);
    if (header?.alg !== 'HS256') return null;

    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
        'raw',
        encoder.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['verify']
    );

    const isValid = await crypto.subtle.verify(
        'HMAC',
        key,
        base64UrlToUint8Array(sigPart),
        encoder.encode(`${headerPart}.${payloadPart}`)
    );
    if (!isValid) return null;

    const payload = decodeBase64UrlJson(payloadPart);
    if (payload?.exp && payload.exp * 1000 < Date.now()) {
        return null;
    }
    return payload;
}

export async function middleware(request) {
    const url = request.nextUrl;
    const { pathname } = url;

    // Skip public files, API routes, and the public scanning route
    if (
        pathname.startsWith('/_next') ||
        pathname.startsWith('/static') ||
        pathname.startsWith('/workers/') ||
        pathname === '/robots.txt' ||
        pathname === '/sitemap.xml' ||
        pathname === '/manifest.webmanifest' ||
        /\.(css|js|mjs|wasm|webmanifest|map|png|jpe?g|webp|svg|ico|woff2?)$/i.test(pathname) ||
        pathname.startsWith('/api') ||
        pathname.startsWith('/scan') // Allow public access to QR scan routes
    ) {
        return NextResponse.next();
    }

    // Mobile/Desktop Detection for Login
    if (pathname === '/login') {
        const { device } = userAgent(request);
        const isMobile = device.type === 'mobile';
        const response = NextResponse.next();
        response.headers.set('x-device-type', isMobile ? 'mobile' : 'desktop');
        return response;
    }

    // Strict Protection for dynamic cafe routes: /:cafe_slug/...
    // Regex to match /:cafe_slug and capture it
    const match = pathname.match(/^\/([a-zA-Z0-9_-]+)(\/|$)/);

    if (match) {
        const routeSlug = match[1];

        // Ignore public routes
        if ([
            'login',
            'signup',
            'forgot-password',
            'reset-password',
            'privacy',
            'terms',
            'refund-policy',
            'contact',
            'superadmin',
            'demo',
            'favicon.ico',
        ].includes(routeSlug)) {
            return NextResponse.next();
        }

        // Check for auth token
        const token = request.cookies.get('token');

        if (!token) {
            // Redirect to login if no token
            return NextResponse.redirect(new URL('/login', request.url));
        }

        // Verify HMAC-SHA256 JWT signature, expiry, and tenant slug
        try {
            const payload = await verifyEdgeJwt(token.value);
            const payloadSlug = payload?.cafeSlug || payload?.cafe?.slug;
            if (!payloadSlug || payloadSlug !== routeSlug) {
                return NextResponse.redirect(new URL('/login', request.url));
            }
        } catch {
            return NextResponse.redirect(new URL('/login', request.url));
        }

        const requestHeaders = new Headers(request.headers);
        requestHeaders.set('x-pathname', pathname);
        return NextResponse.next({ request: { headers: requestHeaders } });
    }

    return NextResponse.next();
}

export const config = {
    matcher: [
        '/((?!api|_next/static|_next/image|favicon.ico).*)',
    ],
};
