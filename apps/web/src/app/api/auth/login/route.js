import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { ensureSchema, getSql } from '@/lib/db';
import { clearPersistentRateLimit, enforcePersistentRateLimit } from '@/lib/rateLimit';
import { attachAuthCookie, signCafeToken } from '@/lib/serverAuth';

export const runtime = 'nodejs';

export async function POST(request) {
    try {
        const { cafeId, password } = await request.json();
        if (!cafeId || !password) {
            return NextResponse.json({ message: 'Cafe ID and password are required' }, { status: 400 });
        }

        const trimmedCafeId = String(cafeId).trim();
        await ensureSchema();
        const sql = getSql();

        const limited =
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'login-cafe',
                identifier: trimmedCafeId,
                includeIp: false,
                maxRequests: 15,
                windowMs: 15 * 60_000,
            })) ||
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'login-ip',
                includeIp: true,
                maxRequests: 40,
                windowMs: 15 * 60_000,
            }));
        if (limited) return limited;

        const rows = await sql`
            SELECT id, slug, name, logo_url, password, theme, COALESCE(token_version, 1) AS token_version
            FROM cafes
            WHERE slug = ${trimmedCafeId}
            LIMIT 1
        `;

        const cafe = rows[0];
        if (!cafe) {
            return NextResponse.json({ message: 'Invalid Cafe ID' }, { status: 400 });
        }

        const isMatch = await bcrypt.compare(String(password), cafe.password);
        if (!isMatch) {
            return NextResponse.json({ message: 'Invalid Credentials' }, { status: 400 });
        }

        await clearPersistentRateLimit(sql, request, {
            keyPrefix: 'login-cafe',
            identifier: trimmedCafeId,
            includeIp: false,
        });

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
