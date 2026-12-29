import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { requirePlatformAdmin } from '@/lib/platformAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request, context) {
    try {
        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { slug } = await context.params;
        const { searchParams } = new URL(request.url);
        const page = Math.max(1, Number.parseInt(searchParams.get('page') || '1', 10) || 1);
        const pageSize = Math.min(100, Math.max(5, Number.parseInt(searchParams.get('pageSize') || '25', 10) || 25));
        const actionFilter = (searchParams.get('action') || '').trim();
        const offset = (page - 1) * pageSize;

        await ensureSchema();
        const sql = getSql();

        const cafeRows = await sql`SELECT slug FROM cafes WHERE slug = ${slug} LIMIT 1`;
        if (cafeRows.length === 0) {
            return NextResponse.json({ message: 'Cafe not found' }, { status: 404 });
        }

        const countRows = actionFilter
            ? await sql`
                SELECT COUNT(*)::int AS cnt
                FROM platform_audit_logs
                WHERE target_cafe_slug = ${slug} AND action = ${actionFilter}
            `
            : await sql`
                SELECT COUNT(*)::int AS cnt
                FROM platform_audit_logs
                WHERE target_cafe_slug = ${slug}
            `;
        const totalCount = Number(countRows[0]?.cnt || 0);
        const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

        let rows;
        try {
            rows = actionFilter
                ? await sql`
                    SELECT id, admin_id, admin_email, action, details, before_state, after_state, reverts_log_id, created_at
                    FROM platform_audit_logs
                    WHERE target_cafe_slug = ${slug} AND action = ${actionFilter}
                    ORDER BY created_at DESC
                    LIMIT ${pageSize} OFFSET ${offset}
                `
                : await sql`
                    SELECT id, admin_id, admin_email, action, details, before_state, after_state, reverts_log_id, created_at
                    FROM platform_audit_logs
                    WHERE target_cafe_slug = ${slug}
                    ORDER BY created_at DESC
                    LIMIT ${pageSize} OFFSET ${offset}
                `;
        } catch (err) {
            if (err?.code !== '42703') throw err;
            // Pre-014 fallback without structured diff columns
            rows = actionFilter
                ? await sql`
                    SELECT id, admin_id, admin_email, action, details, created_at
                    FROM platform_audit_logs
                    WHERE target_cafe_slug = ${slug} AND action = ${actionFilter}
                    ORDER BY created_at DESC
                    LIMIT ${pageSize} OFFSET ${offset}
                `
                : await sql`
                    SELECT id, admin_id, admin_email, action, details, created_at
                    FROM platform_audit_logs
                    WHERE target_cafe_slug = ${slug}
                    ORDER BY created_at DESC
                    LIMIT ${pageSize} OFFSET ${offset}
                `;
        }

        return NextResponse.json({
            logs: rows.map((r) => ({
                id: String(r.id),
                adminId: String(r.admin_id || ''),
                adminEmail: String(r.admin_email || ''),
                action: String(r.action),
                details: String(r.details || ''),
                beforeState: r.before_state || null,
                afterState: r.after_state || null,
                revertsLogId: r.reverts_log_id || null,
                createdAt: r.created_at,
            })),
            page,
            pageSize,
            totalCount,
            totalPages,
        });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/cafes/[slug]/logs', message: 'Platform cafe logs error' });
        return NextResponse.json({ message: 'Failed to load cafe update logs' }, { status: 500 });
    }
}
