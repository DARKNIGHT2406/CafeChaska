import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { ensureSchema, getSql } from '@/lib/db';
import {
    checkPersistentRateLimit,
    clearPersistentRateLimit,
    getPersistentRateLimitCount,
    incrementPersistentRateLimit,
} from '@/lib/rateLimit';
import { attachAuthCookie, signCafeToken } from '@/lib/serverAuth';

export const runtime = 'nodejs';

const DUMMY_BCRYPT_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEeO7e1nT1X9kS6N1H3M5R7T9W1Y3Z5a7b9';
const LOGIN_WINDOW_MS = 15 * 60_000;
const MAX_CAFE_IP_FAILS = 10;
const MAX_IP_FAILS = 40;
const PROGRESSIVE_DELAY_THRESHOLD = 5;
const MAX_PROGRESSIVE_DELAY_MS = 2000;

export async function POST(request) {
    try {
        const { cafeId, password } = await request.json();
        if (!cafeId || !password) {
            return NextResponse.json({ message: 'Cafe ID and password are required' }, { status: 400 });
        }

        const trimmedCafeId = String(cafeId).trim();
        await ensureSchema();
        const sql = getSql();

        const cafeIpOpts = {
            keyPrefix: 'login-cafe-ip',
            identifier: trimmedCafeId,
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
            identifier: trimmedCafeId,
            includeIp: false,
            windowMs: LOGIN_WINDOW_MS,
        };

        const limited =
            (await checkPersistentRateLimit(sql, request, cafeIpOpts)) ||
            (await checkPersistentRateLimit(sql, request, ipOpts));
        if (limited) return limited;

        // Slow down distributed guessing against one cafe without locking out the legitimate owner's IP
        const distFails = await getPersistentRateLimitCount(sql, request, cafeDistOpts);
        if (distFails >= PROGRESSIVE_DELAY_THRESHOLD) {
            const delayMs = Math.min(MAX_PROGRESSIVE_DELAY_MS, (distFails - PROGRESSIVE_DELAY_THRESHOLD + 1) * 200);
            await new Promise((resolve) => setTimeout(resolve, delayMs));
        }

        const rows = await sql`
            SELECT id, slug, name, logo_url, password, theme, COALESCE(token_version, 1) AS token_version
            FROM cafes
            WHERE slug = ${trimmedCafeId}
            LIMIT 1
        `;

        const cafe = rows[0];
        const isMatch = cafe
            ? await bcrypt.compare(String(password), cafe.password)
            : await bcrypt.compare(String(password), DUMMY_BCRYPT_HASH).then(() => false);

        if (!cafe || !isMatch) {
            await Promise.all([
                incrementPersistentRateLimit(sql, request, cafeIpOpts),
                incrementPersistentRateLimit(sql, request, ipOpts),
                incrementPersistentRateLimit(sql, request, cafeDistOpts),
            ]);
            return NextResponse.json({ message: 'Invalid Cafe ID or password' }, { status: 401 });
        }

        await Promise.all([
            clearPersistentRateLimit(sql, request, cafeIpOpts),
            clearPersistentRateLimit(sql, request, cafeDistOpts),
        ]);

        const token = signCafeToken(cafe);
        const logoUrl = cafe.logo_url || null;
        const response = NextResponse.json({
            cafe: {
                id: cafe.id,
                slug: cafe.slug,
                name: cafe.name || cafe.slug,
                logoUrl,
                logo_url: logoUrl,
                theme: cafe.theme || 'japandi',
            },
        });
        return attachAuthCookie(response, token, request);
    } catch (err) {
        console.error('Login error:', err);
        return NextResponse.json({ message: 'Unable to sign in right now' }, { status: 500 });
    }
}
