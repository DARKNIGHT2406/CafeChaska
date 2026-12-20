import { NextResponse } from 'next/server';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { ensureSchema, getSql } from '@/lib/db';
import { validateNewPassword } from '@/lib/passwordPolicy';
import { enforcePersistentRateLimit } from '@/lib/rateLimit';
import { attachAuthCookie, signCafeToken } from '@/lib/serverAuth';
import { MAX_CAFE_NAME_LENGTH, sanitizeCafeName } from '@/lib/cafeValidation';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const CAFE_SLUG_REGEX = /^[A-Za-z0-9-]{3,40}$/;

function isRegistrationAuthorized(request, bodySecret) {
    const serverSecret = process.env.REGISTRATION_SECRET;
    if (!serverSecret || serverSecret.trim() === '') {
        return false;
    }

    const supplied = request.headers.get('x-registration-secret') || bodySecret;
    if (typeof supplied !== 'string' || supplied.length === 0) {
        return false;
    }

    const a = Buffer.from(serverSecret, 'utf8');
    const b = Buffer.from(supplied, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

export async function POST(request) {
    try {
        await ensureSchema();
        const sql = getSql();

        const limited = await enforcePersistentRateLimit(sql, request, {
            keyPrefix: 'register',
            includeIp: true,
            maxRequests: 10,
            windowMs: 15 * 60_000,
        });
        if (limited) return limited;

        const body = await request.json().catch(() => ({}));
        if (!isRegistrationAuthorized(request, body.registrationSecret)) {
            return NextResponse.json({ message: 'Public registration is disabled' }, { status: 403 });
        }

        const { name, slug, password } = body;
        const trimmedSlug = String(slug || '').trim();
        if (!CAFE_SLUG_REGEX.test(trimmedSlug) || typeof password !== 'string') {
            return NextResponse.json(
                { message: 'Slug must be 3-40 characters (letters, numbers, hyphens) and password is required' },
                { status: 400 }
            );
        }

        const displayName = sanitizeCafeName(name) || trimmedSlug;
        if (displayName.length > MAX_CAFE_NAME_LENGTH) {
            return NextResponse.json({ message: `Cafe name must be ${MAX_CAFE_NAME_LENGTH} characters or fewer` }, { status: 400 });
        }

        const passwordCheck = validateNewPassword(password, {
            cafeSlug: trimmedSlug,
            cafeName: displayName,
        });
        if (!passwordCheck.valid) {
            return NextResponse.json({ message: passwordCheck.error }, { status: 400 });
        }

        const existing = await sql`SELECT id FROM cafes WHERE slug = ${trimmedSlug} LIMIT 1`;
        if (existing.length > 0) {
            return NextResponse.json({ message: 'Cafe already exists' }, { status: 400 });
        }

        const hashed = await bcrypt.hash(String(password), 12);
        const id = crypto.randomUUID();

        await sql`
            INSERT INTO cafes (id, slug, name, password, theme, token_version)
            VALUES (${id}, ${trimmedSlug}, ${displayName}, ${hashed}, 'japandi', 1)
        `;

        const ownerUserId = `owner-${trimmedSlug}`;
        await sql`
            INSERT INTO cafe_users (
                id, cafe_id, name, username, email, password_hash, role, is_active, must_change_password, token_version
            )
            VALUES (
                ${ownerUserId}, ${trimmedSlug}, ${displayName}, 'owner', NULL, ${hashed}, 'owner', true, false, 1
            )
            ON CONFLICT (cafe_id, username) DO NOTHING
        `.catch(() => {});

        const token = signCafeToken(
            { id, slug: trimmedSlug, name: displayName, tokenVersion: 1 },
            { id: ownerUserId, role: 'owner', name: displayName, tokenVersion: 1 }
        );
        const response = NextResponse.json({
            cafe: { id, slug: trimmedSlug, name: displayName, theme: 'japandi' },
            user: { id: ownerUserId, name: displayName, username: 'owner', role: 'owner', mustChangePassword: false },
        }, { status: 201 });
        return attachAuthCookie(response, token, request);
    } catch (err) {
        captureServerError({ err, route: '/api/auth/register', message: 'Register error' });
        return NextResponse.json({ message: 'Failed to register cafe' }, { status: 500 });
    }
}
