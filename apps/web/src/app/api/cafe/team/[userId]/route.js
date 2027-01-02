import { NextResponse } from 'next/server';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import { recordCafeAudit } from '@/lib/auditLog';
import { PERMISSIONS } from '@/lib/permissions';
import { getClientIp } from '@/lib/rateLimit';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const BCRYPT_COST = 12;

const UpdateUserSchema = z.object({
    role: z.enum(['manager', 'staff']).optional(),
    isActive: z.boolean().optional(),
    resetPassword: z.boolean().optional(),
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

export async function PATCH(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireAuth(request, { permission: PERMISSIONS.TEAM_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;

        const { userId } = await context.params;
        const body = await request.json().catch(() => ({}));
        const parsed = UpdateUserSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ message: 'Invalid team update payload' }, { status: 400 });
        }

        const { role, isActive, resetPassword } = parsed.data;
        if (role === undefined && isActive === undefined && !resetPassword) {
            return NextResponse.json({ message: 'Nothing to update' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, auth.cafe.slug);
        if (billingErr) return billingErr;

        const existingRows = await sql`
            SELECT id, cafe_id, name, username, email, role, is_active, must_change_password, COALESCE(token_version, 1) AS token_version
            FROM cafe_users
            WHERE id = ${userId} AND cafe_id = ${auth.cafe.slug}
            LIMIT 1
        `;
        if (existingRows.length === 0) {
            return NextResponse.json({ message: 'Team member not found' }, { status: 404 });
        }
        const target = existingRows[0];

        if (target.role === 'owner' || target.id === auth.user.id) {
            return NextResponse.json({ message: 'Owner account cannot be modified from Team management' }, { status: 400 });
        }

        let temporaryPassword = null;
        let nextHash = null;
        if (resetPassword) {
            temporaryPassword = `Tmp${crypto.randomBytes(9).toString('base64url')}`;
            nextHash = await bcrypt.hash(temporaryPassword, BCRYPT_COST);
        }

        const updatedRows = await sql`
            UPDATE cafe_users
            SET
                role = COALESCE(${role ?? null}, role),
                is_active = COALESCE(${isActive ?? null}, is_active),
                password_hash = COALESCE(${nextHash}, password_hash),
                must_change_password = CASE WHEN ${Boolean(resetPassword)} THEN true ELSE must_change_password END,
                token_version = COALESCE(token_version, 1) + 1
            WHERE id = ${userId} AND cafe_id = ${auth.cafe.slug} AND role <> 'owner'
            RETURNING id, cafe_id, name, username, email, role, is_active, must_change_password, created_at, last_login_at
        `;

        if (updatedRows.length === 0) {
            return NextResponse.json({ message: 'Team member not found' }, { status: 404 });
        }

        const ip = getClientIp(request);
        const actions = [];
        if (role !== undefined && role !== target.role) actions.push(`role:${target.role}->${role}`);
        if (isActive !== undefined && isActive !== target.is_active) actions.push(`active:${isActive}`);
        if (resetPassword) actions.push('password_reset');

        await recordCafeAudit(sql, {
            cafeSlug: auth.cafe.slug,
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            actorRole: auth.user.role,
            action: resetPassword
                ? 'team_password_reset'
                : isActive === false
                    ? 'team_user_deactivated'
                    : isActive === true
                        ? 'team_user_reactivated'
                        : 'team_role_changed',
            targetType: 'cafe_user',
            targetId: userId,
            ip,
            details: `username=${target.username};${actions.join(';')}`,
        });

        return NextResponse.json(
            {
                user: sanitizeTeamMember(updatedRows[0]),
                ...(temporaryPassword ? { temporaryPassword } : {}),
            },
            { headers: { 'Cache-Control': 'private, no-store' } }
        );
    } catch (err) {
        captureServerError({ err, route: '/api/cafe/team/[userId]', message: 'Update team user error' });
        return NextResponse.json({ message: 'Failed to update team member' }, { status: 500 });
    }
}
