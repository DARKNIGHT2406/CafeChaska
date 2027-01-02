import { NextResponse } from 'next/server';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import { recordCafeAudit } from '@/lib/auditLog';
import { validateNewPassword } from '@/lib/passwordPolicy';
import { PERMISSIONS } from '@/lib/permissions';
import { getClientIp } from '@/lib/rateLimit';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const USERNAME_REGEX = /^[a-zA-Z0-9._-]{3,32}$/;
const BCRYPT_COST = 12;

const CreateUserSchema = z.object({
    name: z.string().trim().min(1, 'Name is required').max(60, 'Name must be 60 characters or fewer'),
    username: z
        .string()
        .trim()
        .regex(USERNAME_REGEX, 'Username must be 3-32 characters (letters, numbers, ., _, -)'),
    role: z.enum(['manager', 'staff'], { errorMap: () => ({ message: 'Role must be manager or staff' }) }),
    temporaryPassword: z.string().min(1, 'Temporary password is required'),
});

function sanitizeTeamMember(row) {
    return {
        id: row.id,
        cafeId: row.cafe_id,
        name: row.name,
        username: row.username,
        email: row.email || null,
        role: row.role,
        isActive: row.is_active !== false,
        mustChangePassword: Boolean(row.must_change_password),
        createdAt: row.created_at,
        lastLoginAt: row.last_login_at || null,
    };
}

function isMissingTeamTableError(err) {
    const code = err?.code;
    const msg = String(err?.message || '').toLowerCase();
    return code === '42P01' || (msg.includes('cafe_users') && msg.includes('does not exist'));
}

async function ensureOwnerBackfillRow(sql, cafeSlug) {
    const existingOwner = await sql`
        SELECT id FROM cafe_users
        WHERE cafe_id = ${cafeSlug} AND username = 'owner'
        LIMIT 1
    `;
    if (existingOwner.length > 0) return;

    await sql`
        INSERT INTO cafe_users (
            id, cafe_id, name, username, email, password_hash, role,
            is_active, must_change_password, token_version, created_at
        )
        SELECT
            ${`owner-${cafeSlug}`},
            c.slug,
            COALESCE(NULLIF(TRIM(c.name), ''), c.slug),
            'owner',
            NULL,
            c.password,
            'owner',
            true,
            false,
            COALESCE(c.token_version, 1),
            COALESCE(c.created_at, NOW())
        FROM cafes c
        WHERE c.slug = ${cafeSlug}
        ON CONFLICT (cafe_id, username) DO NOTHING
    `;
}

export async function GET(request) {
    try {
        const auth = await requireAuth(request, { permission: PERMISSIONS.TEAM_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        await ensureOwnerBackfillRow(sql, auth.cafe.slug);
        const rows = await sql`
            SELECT id, cafe_id, name, username, email, role, is_active, must_change_password, created_at, last_login_at
            FROM cafe_users
            WHERE cafe_id = ${auth.cafe.slug}
            ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, created_at ASC
        `;
        return NextResponse.json(
            { users: rows.map(sanitizeTeamMember) },
            { headers: { 'Cache-Control': 'private, no-store' } }
        );
    } catch (err) {
        if (isMissingTeamTableError(err)) {
            return NextResponse.json(
                { message: 'Team management requires database migration 003 (cafe_users table is missing). Run npm run migrate first.' },
                { status: 503 }
            );
        }
        captureServerError({ err, route: '/api/cafe/team', message: 'List team users error' });
        return NextResponse.json({ message: 'Failed to load team members' }, { status: 500 });
    }
}

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { permission: PERMISSIONS.TEAM_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();
        await ensureOwnerBackfillRow(sql, auth.cafe.slug);
        const billingErr = await requireActiveSubscriptionWrite(sql, auth.cafe.slug);
        if (billingErr) return billingErr;

        const body = await request.json().catch(() => ({}));
        if (body?.cafeId && body.cafeId !== auth.cafe.slug) {
            return NextResponse.json({ message: 'Forbidden: cross-cafe access denied' }, { status: 403 });
        }

        const parsed = CreateUserSchema.safeParse(body);
        if (!parsed.success) {
            const firstMsg = parsed.error?.issues?.[0]?.message || 'Invalid team member details';
            return NextResponse.json({ message: firstMsg }, { status: 400 });
        }

        const cleanName = parsed.data.name.replace(/[<>]/g, '').trim();
        const cleanUsername = parsed.data.username.toLowerCase();
        if (!cleanName) {
            return NextResponse.json({ message: 'Valid name is required' }, { status: 400 });
        }
        if (cleanUsername === 'owner') {
            return NextResponse.json({ message: 'Username "owner" is reserved' }, { status: 400 });
        }

        const pwCheck = validateNewPassword(parsed.data.temporaryPassword, {
            cafeSlug: auth.cafe.slug,
            cafeName: cleanName,
        });
        if (!pwCheck.valid) {
            return NextResponse.json({ message: pwCheck.error }, { status: 400 });
        }

        const existing = await sql`
            SELECT id FROM cafe_users
            WHERE cafe_id = ${auth.cafe.slug} AND username = ${cleanUsername}
            LIMIT 1
        `;
        if (existing.length > 0) {
            return NextResponse.json({ message: 'Username already exists for this cafe' }, { status: 409 });
        }

        const userId = crypto.randomUUID();
        const passwordHash = await bcrypt.hash(parsed.data.temporaryPassword, BCRYPT_COST);

        const inserted = await sql`
            INSERT INTO cafe_users (
                id, cafe_id, name, username, email, password_hash, role, is_active, must_change_password, token_version
            )
            VALUES (
                ${userId}, ${auth.cafe.slug}, ${cleanName}, ${cleanUsername}, NULL, ${passwordHash},
                ${parsed.data.role}, true, true, 1
            )
            RETURNING id, cafe_id, name, username, email, role, is_active, must_change_password, created_at, last_login_at
        `;

        await recordCafeAudit(sql, {
            cafeSlug: auth.cafe.slug,
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            actorRole: auth.user.role,
            action: 'team_user_created',
            targetType: 'cafe_user',
            targetId: userId,
            ip: getClientIp(request),
            details: `username=${cleanUsername};role=${parsed.data.role}`,
        });

        return NextResponse.json(
            {
                user: sanitizeTeamMember(inserted[0]),
                temporaryPassword: parsed.data.temporaryPassword,
            },
            { status: 201, headers: { 'Cache-Control': 'private, no-store' } }
        );
    } catch (err) {
        if (isMissingTeamTableError(err)) {
            return NextResponse.json(
                { message: 'Team management requires database migration 003 (cafe_users table is missing). Run npm run migrate first.' },
                { status: 503 }
            );
        }
        if (err?.code === '23505') {
            return NextResponse.json({ message: 'Username already exists for this cafe' }, { status: 409 });
        }
        captureServerError({ err, route: '/api/cafe/team', message: 'Create team user error' });
        return NextResponse.json({ message: 'Failed to create team member' }, { status: 500 });
    }
}
