import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { hashSecretToken, sendAndLogEmail } from '@/lib/emailProvider';
import { validateNewPassword } from '@/lib/passwordPolicy';
import { requirePlatformAdmin, writePlatformAuditLogTx } from '@/lib/platformAuth';
import { enforcePersistentRateLimit, getClientIp } from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const BCRYPT_COST = 12;
const USERNAME_REGEX = /^[a-zA-Z0-9._-]{3,32}$/;

const CreateStaffSchema = z.object({
    name: z.string().trim().min(1, 'Name is required').max(60),
    username: z.string().trim().regex(USERNAME_REGEX, 'Username must be 3-32 characters (letters, numbers, ., _, -)'),
    role: z.enum(['manager', 'staff']),
    email: z.string().trim().email().max(160).or(z.literal('')).optional(),
    password: z.string().min(1, 'Temporary password is required'),
    reason: z.string().trim().min(3).max(200).optional(),
});

const PatchUserSchema = z.discriminatedUnion('action', [
    z.object({
        action: z.literal('set_active'),
        userId: z.string().trim().min(1).max(80),
        isActive: z.boolean(),
        reason: z.string().trim().min(3, 'Audit reason is required (min 3 characters)').max(200),
    }),
    z.object({
        action: z.literal('send_reset_link'),
        userId: z.string().trim().min(1).max(80),
        reason: z.string().trim().min(3).max(200).optional(),
    }),
]);

function mapCafeUser(row) {
    return {
        id: String(row.id),
        cafeId: String(row.cafe_id),
        name: String(row.name || row.username),
        username: String(row.username),
        email: row.email || null,
        emailVerified: Boolean(row.email_verified_at),
        phone: row.phone || '',
        role: String(row.role),
        isActive: row.is_active !== false,
        mustChangePassword: Boolean(row.must_change_password),
        tokenVersion: Number(row.token_version || 1),
        createdAt: row.created_at,
        lastLoginAt: row.last_login_at || null,
    };
}

export async function GET(request, context) {
    try {
        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { slug } = await context.params;
        await ensureSchema();
        const sql = getSql();

        const cafeRows = await sql`SELECT slug FROM cafes WHERE slug = ${slug} LIMIT 1`;
        if (cafeRows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const rows = await sql`
            SELECT
                id, cafe_id, name, username, email, email_verified_at, phone,
                role, is_active, must_change_password, COALESCE(token_version, 1) AS token_version,
                created_at, last_login_at
            FROM cafe_users
            WHERE cafe_id = ${slug}
            ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, created_at ASC
        `;

        return NextResponse.json({ users: rows.map(mapCafeUser) });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]/users', message: 'Platform list cafe users error' });
        return NextResponse.json({ message: 'Failed to load cafe employees' }, { status: 500 });
    }
}

export async function POST(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requirePlatformAdmin(request, { allowedRoles: ['super_admin'] });
        if (auth.errorResponse) return auth.errorResponse;

        const { slug } = await context.params;
        const body = await request.json().catch(() => ({}));
        const parsed = CreateStaffSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error.issues[0]?.message || 'Invalid employee payload' },
                { status: 400 }
            );
        }

        const input = parsed.data;
        const username = input.username.trim().toLowerCase();
        const cleanName = input.name.replace(/[<>]/g, '').trim();
        const cleanEmail = input.email ? input.email.trim().toLowerCase() : null;
        const cleanReason = (input.reason || 'superadmin_created_employee').replace(/[<>]/g, '').trim();
        const ip = getClientIp(request);

        await ensureSchema();
        const sql = getSql();

        const cafeRows = await sql`SELECT slug, name FROM cafes WHERE slug = ${slug} LIMIT 1`;
        if (cafeRows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const pwCheck = validateNewPassword(input.password, {
            cafeSlug: slug,
            cafeName: cafeRows[0].name,
        });
        if (!pwCheck.valid) {
            return NextResponse.json({ message: pwCheck.error }, { status: 400 });
        }

        const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
        const userId = crypto.randomUUID();

        const txResults = await sql.transaction((tx) => [
            tx`
                INSERT INTO cafe_users (
                    id, cafe_id, name, username, email, password_hash,
                    role, is_active, must_change_password, token_version
                )
                VALUES (
                    ${userId}, ${slug}, ${cleanName}, ${username}, ${cleanEmail}, ${passwordHash},
                    ${input.role}, true, true, 1
                )
                RETURNING
                    id, cafe_id, name, username, email, email_verified_at, phone,
                    role, is_active, must_change_password, COALESCE(token_version, 1) AS token_version,
                    created_at, last_login_at
            `,
            writePlatformAuditLogTx(tx, {
                adminId: auth.admin.id,
                adminEmail: auth.admin.email,
                action: 'platform_create_cafe_user',
                targetCafeSlug: slug,
                ip,
                details: cleanReason,
                beforeState: null,
                afterState: {
                    userId,
                    username,
                    name: cleanName,
                    role: input.role,
                    isActive: true,
                },
            }),
        ]);

        return NextResponse.json(
            {
                ok: true,
                message: `Employee "${username}" (${input.role}) created.`,
                user: mapCafeUser(txResults[0][0]),
            },
            { status: 201 }
        );
    } catch (err) {
        if (err?.code === '23505') {
            return NextResponse.json({ message: 'Username already exists for this cafe' }, { status: 409 });
        }
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]/users', message: 'Platform create cafe user error' });
        return NextResponse.json({ message: 'Failed to create cafe employee' }, { status: 500 });
    }
}

export async function PATCH(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { slug } = await context.params;
        const body = await request.json().catch(() => ({}));
        const parsed = PatchUserSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error.issues[0]?.message || 'Invalid employee update payload' },
                { status: 400 }
            );
        }

        const input = parsed.data;
        const ip = getClientIp(request);
        await ensureSchema();
        const sql = getSql();

        const cafeRows = await sql`SELECT slug, name FROM cafes WHERE slug = ${slug} LIMIT 1`;
        if (cafeRows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const userRows = await sql`
            SELECT
                id, cafe_id, name, username, email, email_verified_at, phone,
                role, is_active, must_change_password, COALESCE(token_version, 1) AS token_version,
                created_at, last_login_at
            FROM cafe_users
            WHERE id = ${input.userId} AND cafe_id = ${slug}
            LIMIT 1
        `;
        if (userRows.length === 0) {
            return NextResponse.json({ message: 'Employee not found for this cafe' }, { status: 404 });
        }
        const target = userRows[0];

        if (input.action === 'set_active') {
            if (auth.admin.role !== 'super_admin') {
                return NextResponse.json(
                    { message: 'Forbidden: super_admin role is required to activate or deactivate employees' },
                    { status: 403 }
                );
            }
            if (target.role === 'owner' && input.isActive === false) {
                return NextResponse.json(
                    { message: 'Owner account cannot be deactivated here; use Suspend Cafe instead.' },
                    { status: 400 }
                );
            }

            const prevActive = target.is_active !== false;
            const prevVersion = Number(target.token_version || 1);
            const nextVersion = input.isActive ? prevVersion : prevVersion + 1;
            const cleanReason = input.reason.replace(/[<>]/g, '').trim();

            const txResults = await sql.transaction((tx) => [
                tx`
                    UPDATE cafe_users
                    SET
                        is_active = ${input.isActive},
                        token_version = ${nextVersion}
                    WHERE id = ${target.id}
                      AND cafe_id = ${slug}
                    RETURNING
                        id, cafe_id, name, username, email, email_verified_at, phone,
                        role, is_active, must_change_password, COALESCE(token_version, 1) AS token_version,
                        created_at, last_login_at
                `,
                writePlatformAuditLogTx(tx, {
                    adminId: auth.admin.id,
                    adminEmail: auth.admin.email,
                    action: input.isActive ? 'platform_activate_cafe_user' : 'platform_deactivate_cafe_user',
                    targetCafeSlug: slug,
                    ip,
                    details: cleanReason,
                    beforeState: {
                        userId: target.id,
                        username: target.username,
                        isActive: prevActive,
                        tokenVersion: prevVersion,
                    },
                    afterState: {
                        userId: target.id,
                        username: target.username,
                        isActive: input.isActive,
                        tokenVersion: nextVersion,
                    },
                }),
            ]);

            return NextResponse.json({
                ok: true,
                message: input.isActive
                    ? `Employee "${target.username}" activated.`
                    : `Employee "${target.username}" deactivated and active sessions revoked.`,
                user: mapCafeUser(txResults[0][0]),
            });
        }

        // send_reset_link
        const userResetLimit = {
            keyPrefix: 'superadmin-user-reset-link',
            identifier: `${slug}:${target.id}`,
            includeIp: false,
            maxRequests: 5,
            windowMs: 15 * 60_000,
        };
        const resetIpLimit = {
            keyPrefix: 'superadmin-reset-link-ip',
            identifier: String(auth.admin.id),
            includeIp: true,
            maxRequests: 15,
            windowMs: 15 * 60_000,
        };
        const resetLimited =
            (await enforcePersistentRateLimit(sql, request, userResetLimit)) ||
            (await enforcePersistentRateLimit(sql, request, resetIpLimit));
        if (resetLimited) return resetLimited;

        if (!target.email || !target.email_verified_at) {
            return NextResponse.json(
                { message: 'Cannot send password reset link: user has no verified email address' },
                { status: 400 }
            );
        }

        const rawToken = crypto.randomBytes(32).toString('base64url');
        const tokenHash = hashSecretToken(rawToken);
        const cleanReason = (input.reason || `send_reset_link:${target.username}`).replace(/[<>]/g, '').trim();

        await sql.transaction((tx) => [
            tx`
                INSERT INTO password_reset_tokens (id, token_hash, user_id, cafe_id, expires_at, ip)
                VALUES (
                    ${crypto.randomUUID()},
                    ${tokenHash},
                    ${target.id},
                    ${slug},
                    NOW() + INTERVAL '30 minutes',
                    ${ip}
                )
            `,
            writePlatformAuditLogTx(tx, {
                adminId: auth.admin.id,
                adminEmail: auth.admin.email,
                action: 'platform_send_user_reset_link',
                targetCafeSlug: slug,
                ip,
                details: cleanReason,
                beforeState: { userId: target.id, username: target.username },
                afterState: { userId: target.id, username: target.username, resetLinkDispatched: true },
            }),
        ]);

        const origin = process.env.FRONTEND_URL?.trim() || new URL(request.url).origin;
        const cleanOrigin = origin.replace(/\/+$/, '');
        const resetUrl = `${cleanOrigin}/reset-password?token=${encodeURIComponent(rawToken)}`;

        const mailRes = await sendAndLogEmail(sql, {
            to: String(target.email),
            cafeSlug: slug,
            template: 'superadmin_user_password_reset',
            subject: `Cafe Chaska — Password reset for ${cafeRows[0].name || slug}`,
            text: `A platform administrator initiated a password reset for ${target.username} at ${cafeRows[0].name || slug} (${slug}). Open this one-time link within 30 minutes to set a new password: ${resetUrl}`,
            html: `<p>A platform administrator initiated a password reset for <strong>${target.username}</strong> at <strong>${cafeRows[0].name || slug}</strong> (${slug}).</p><p><a href="${resetUrl}">Reset your password</a> (single-use, expires in 30 minutes).</p>`,
        });

        if (!mailRes?.ok) {
            return NextResponse.json(
                {
                    message: 'Could not deliver password reset email. Check RESEND_API_KEY and MAIL_FROM configuration.',
                    sentToVerifiedEmail: false,
                },
                { status: 502 }
            );
        }

        return NextResponse.json({
            ok: true,
            sentToVerifiedEmail: true,
            expiresInMinutes: 30,
            message: `One-time password reset link sent to ${target.username}'s verified email.`,
        });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]/users', message: 'Platform update cafe user error' });
        return NextResponse.json({ message: 'Failed to update cafe employee' }, { status: 500 });
    }
}
