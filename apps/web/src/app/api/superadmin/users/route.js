import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { ensureSchema, getSql } from '@/lib/db';
import { validateNewPassword } from '@/lib/passwordPolicy';
import { normalizePlatformRole, requireSuperAdmin, writePlatformAuditLogTx } from '@/lib/platformAuth';
import { getClientIp } from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const BCRYPT_COST = 12;

const CreatePlatformAdminSchema = z.object({
    email: z.string().trim().email('Valid email address is required').max(160),
    name: z.string().trim().min(1, 'Name is required').max(60),
    role: z.enum(['super_admin', 'support']),
    password: z.string().min(1, 'Password is required'),
    reason: z.string().trim().max(200).optional(),
});

const PatchPlatformAdminSchema = z.object({
    adminId: z.string().trim().min(1, 'adminId is required').max(80),
    role: z.enum(['super_admin', 'support']).optional(),
    isActive: z.boolean().optional(),
    reason: z.string().trim().max(200).optional(),
});

function mapPlatformAdminRow(row) {
    return {
        id: String(row.id),
        email: String(row.email),
        name: String(row.name || 'Platform Admin'),
        role: normalizePlatformRole(row.role),
        isActive: row.is_active !== false,
        totpEnabled: Boolean(row.totp_enabled),
        tokenVersion: Number(row.token_version || 1),
        createdAt: row.created_at || null,
        lastLoginAt: row.last_login_at || null,
    };
}

export async function GET(request) {
    try {
        const auth = await requireSuperAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();

        let roleSchemaReady = true;
        let rows;
        try {
            rows = await sql`
                SELECT
                    id,
                    email,
                    name,
                    COALESCE(role, 'super_admin') AS role,
                    is_active,
                    COALESCE(totp_enabled, false) AS totp_enabled,
                    COALESCE(token_version, 1) AS token_version,
                    created_at,
                    last_login_at
                FROM platform_admins
                ORDER BY CASE WHEN COALESCE(role, 'super_admin') = 'super_admin' THEN 0 ELSE 1 END, created_at ASC
            `;
        } catch (err) {
            if (err?.code !== '42703') throw err;
            roleSchemaReady = false;
            try {
                rows = await sql`
                    SELECT
                        id,
                        email,
                        name,
                        is_active,
                        COALESCE(totp_enabled, false) AS totp_enabled,
                        COALESCE(token_version, 1) AS token_version,
                        created_at,
                        last_login_at
                    FROM platform_admins
                    ORDER BY created_at ASC
                `;
            } catch (err2) {
                if (err2?.code !== '42703') throw err2;
                rows = await sql`
                    SELECT id, email, name, is_active, COALESCE(token_version, 1) AS token_version, created_at, last_login_at
                    FROM platform_admins
                    ORDER BY created_at ASC
                `;
            }
        }

        return NextResponse.json(
            {
                users: rows.map(mapPlatformAdminRow),
                roleSchemaReady,
            },
            { headers: { 'Cache-Control': 'private, no-store' } }
        );
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/users', message: 'List platform admins error' });
        return NextResponse.json({ message: 'Failed to load platform admin accounts' }, { status: 500 });
    }
}

export async function POST(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireSuperAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const body = await request.json().catch(() => ({}));
        const parsed = CreatePlatformAdminSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error.issues[0]?.message || 'Invalid platform admin payload' },
                { status: 400 }
            );
        }

        const input = parsed.data;
        const cleanEmail = input.email.trim().toLowerCase();
        const cleanName = input.name.replace(/[<>]/g, '').trim();
        if (!cleanName) {
            return NextResponse.json({ message: 'Name is required' }, { status: 400 });
        }

        const pwCheck = validateNewPassword(input.password, { cafeName: cleanName });
        if (!pwCheck.valid) {
            return NextResponse.json({ message: pwCheck.error }, { status: 400 });
        }

        const cleanReason = (input.reason || 'Created platform admin account').replace(/[<>]/g, '').trim() || 'Created platform admin account';
        const ip = getClientIp(request);

        await ensureSchema();
        const sql = getSql();

        const existingRows = await sql`
            SELECT id FROM platform_admins WHERE LOWER(email) = ${cleanEmail} LIMIT 1
        `;
        if (existingRows.length > 0) {
            return NextResponse.json({ message: 'A platform admin with this email already exists' }, { status: 409 });
        }

        const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
        const newId = crypto.randomUUID();

        let txResults;
        try {
            txResults = await sql.transaction((tx) => [
                tx`
                    INSERT INTO platform_admins (
                        id, email, name, password_hash, role, is_active, token_version
                    )
                    VALUES (
                        ${newId}, ${cleanEmail}, ${cleanName}, ${passwordHash}, ${input.role}, true, 1
                    )
                    RETURNING id, email, name, role, is_active, COALESCE(token_version, 1) AS token_version, created_at, last_login_at
                `,
                writePlatformAuditLogTx(tx, {
                    adminId: auth.admin.id,
                    adminEmail: auth.admin.email,
                    action: 'platform_create_admin',
                    targetCafeSlug: '',
                    ip,
                    details: cleanReason,
                    beforeState: null,
                    afterState: {
                        adminId: newId,
                        email: cleanEmail,
                        name: cleanName,
                        role: input.role,
                        isActive: true,
                    },
                }),
            ]);
        } catch (err) {
            if (err?.code === '42703') {
                return NextResponse.json(
                    { message: 'Admin RBAC requires database migration 016. Run npm run migrate first.' },
                    { status: 503 }
                );
            }
            if (err?.code === '23505') {
                return NextResponse.json({ message: 'A platform admin with this email already exists' }, { status: 409 });
            }
            throw err;
        }

        const created = txResults?.[0]?.[0];
        return NextResponse.json(
            {
                ok: true,
                message: `Platform ${input.role} account created for ${cleanEmail}.`,
                user: mapPlatformAdminRow({ ...created, totp_enabled: false }),
            },
            { status: 201 }
        );
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/users', message: 'Create platform admin error' });
        return NextResponse.json({ message: 'Failed to create platform admin account' }, { status: 500 });
    }
}

export async function PATCH(request) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const auth = await requireSuperAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const body = await request.json().catch(() => ({}));
        const parsed = PatchPlatformAdminSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { message: parsed.error.issues[0]?.message || 'Invalid update payload' },
                { status: 400 }
            );
        }

        const input = parsed.data;
        if (input.role === undefined && input.isActive === undefined) {
            return NextResponse.json({ message: 'Provide role or isActive to update' }, { status: 400 });
        }

        const cleanReason = (input.reason || 'Updated platform admin access').replace(/[<>]/g, '').trim() || 'Updated platform admin access';
        const ip = getClientIp(request);

        await ensureSchema();
        const sql = getSql();

        let targetRows;
        try {
            targetRows = await sql`
                SELECT
                    id, email, name, COALESCE(role, 'super_admin') AS role,
                    is_active, COALESCE(token_version, 1) AS token_version
                FROM platform_admins
                WHERE id = ${input.adminId}
                LIMIT 1
            `;
        } catch (err) {
            if (err?.code === '42703') {
                return NextResponse.json(
                    { message: 'Admin RBAC requires database migration 016. Run npm run migrate first.' },
                    { status: 503 }
                );
            }
            throw err;
        }

        if (targetRows.length === 0) {
            return NextResponse.json({ message: 'Platform admin account not found' }, { status: 404 });
        }

        const target = targetRows[0];
        const prevRole = normalizePlatformRole(target.role);
        const prevActive = target.is_active !== false;
        const prevVersion = Number(target.token_version || 1);

        const nextRole = input.role ?? prevRole;
        const nextIsActive = input.isActive ?? prevActive;

        if (target.id === auth.admin.id && nextIsActive === false) {
            return NextResponse.json({ message: 'You cannot deactivate your own admin account' }, { status: 400 });
        }
        if (target.id === auth.admin.id && nextRole === 'support') {
            return NextResponse.json({ message: 'You cannot demote your own super_admin role' }, { status: 400 });
        }

        const leavesActiveSuperAdminCheck =
            prevRole === 'super_admin' && prevActive && (nextRole !== 'super_admin' || nextIsActive === false);
        const shouldBumpVersion = nextRole !== prevRole || nextIsActive !== prevActive;

        const auditId = crypto.randomUUID();
        const beforeSnapshot = {
            adminId: String(target.id),
            email: String(target.email),
            role: prevRole,
            isActive: prevActive,
            tokenVersion: prevVersion,
        };

        let updatedRows;
        try {
            updatedRows = await sql`
                WITH lock_all AS (
                    SELECT
                        id,
                        COALESCE(role, 'super_admin') AS role,
                        is_active
                    FROM platform_admins
                    FOR UPDATE
                ),
                other_active_supers AS (
                    SELECT COUNT(*)::int AS cnt
                    FROM lock_all
                    WHERE id <> ${target.id}
                      AND role = 'super_admin'
                      AND is_active = true
                ),
                upd AS (
                    UPDATE platform_admins p
                    SET
                        role = ${nextRole},
                        is_active = ${nextIsActive},
                        token_version = CASE
                            WHEN ${shouldBumpVersion} THEN COALESCE(p.token_version, 1) + 1
                            ELSE COALESCE(p.token_version, 1)
                        END
                    FROM other_active_supers o
                    WHERE p.id = ${target.id}
                      AND (${leavesActiveSuperAdminCheck} = false OR o.cnt >= 1)
                    RETURNING
                        p.id,
                        p.email,
                        p.name,
                        COALESCE(p.role, 'super_admin') AS role,
                        p.is_active,
                        COALESCE(p.totp_enabled, false) AS totp_enabled,
                        COALESCE(p.token_version, 1) AS token_version,
                        p.created_at,
                        p.last_login_at
                ),
                audit AS (
                    INSERT INTO platform_audit_logs (
                        id, admin_id, admin_email, action, target_cafe_slug, ip, details, before_state, after_state
                    )
                    SELECT
                        ${auditId},
                        ${auth.admin.id},
                        ${auth.admin.email},
                        'platform_update_admin',
                        '',
                        ${ip},
                        ${cleanReason},
                        ${JSON.stringify(beforeSnapshot)}::jsonb,
                        jsonb_build_object(
                            'adminId', upd.id,
                            'email', upd.email,
                            'role', upd.role,
                            'isActive', upd.is_active,
                            'tokenVersion', upd.token_version
                        )
                    FROM upd
                    RETURNING id
                )
                SELECT upd.*
                FROM upd
                CROSS JOIN audit
            `;
        } catch (err) {
            if (err?.code === '42703') {
                return NextResponse.json(
                    { message: 'Admin RBAC requires database migration 016. Run npm run migrate first.' },
                    { status: 503 }
                );
            }
            throw err;
        }

        if (!updatedRows || updatedRows.length === 0) {
            return NextResponse.json(
                { message: 'Cannot deactivate or demote the last active super_admin account' },
                { status: 409 }
            );
        }

        const updated = mapPlatformAdminRow(updatedRows[0]);
        return NextResponse.json({
            ok: true,
            message: `Updated ${updated.email} (${updated.role}, ${updated.isActive ? 'active' : 'inactive'}).`,
            user: updated,
        });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/users', message: 'Update platform admin error' });
        return NextResponse.json({ message: 'Failed to update platform admin account' }, { status: 500 });
    }
}
