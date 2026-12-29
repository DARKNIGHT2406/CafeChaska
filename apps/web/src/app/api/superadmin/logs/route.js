import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { requirePlatformAdmin } from '@/lib/platformAuth';
import { isPlainObject, isReversibleAuditEntry, parseAuditDateParam } from '@/lib/superadminRevert';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request) {
    try {
        const auth = await requirePlatformAdmin(request);
        if (auth.errorResponse) return auth.errorResponse;

        const { searchParams } = new URL(request.url);
        const rawPage = Number.parseInt(searchParams.get('page') || '1', 10);
        const rawPageSize = Number.parseInt(searchParams.get('pageSize') || '25', 10);
        const page = Number.isFinite(rawPage) ? Math.max(1, rawPage) : 1;
        const pageSize = Number.isFinite(rawPageSize) ? Math.min(100, Math.max(5, rawPageSize)) : 25;
        const offset = (page - 1) * pageSize;

        const cafeSlug = (searchParams.get('cafe_slug') || '').trim().toLowerCase();
        const actorEmail = (searchParams.get('actor_email') || '').trim().toLowerCase();
        const adminId = (searchParams.get('admin_id') || '').trim();
        const action = (searchParams.get('action') || '').trim();

        const fromParsed = parseAuditDateParam(searchParams.get('from'), 'from');
        if (fromParsed.error) {
            return NextResponse.json({ message: fromParsed.error }, { status: 400 });
        }
        const toParsed = parseAuditDateParam(searchParams.get('to'), 'to');
        if (toParsed.error) {
            return NextResponse.json({ message: toParsed.error }, { status: 400 });
        }

        const hasCafe = cafeSlug.length > 0;
        const hasActorEmail = actorEmail.length > 0;
        const actorLike = `%${actorEmail}%`;
        const hasAdminId = adminId.length > 0;
        const hasAction = action.length > 0;
        const fromIso = fromParsed.iso;
        const toIso = toParsed.iso;
        const hasFrom = fromIso !== null;
        const hasTo = toIso !== null;

        await ensureSchema();
        const sql = getSql();

        const [countRows, actionOptionRows] = await Promise.all([
            sql`
                SELECT COUNT(*)::int AS cnt
                FROM platform_audit_logs l
                WHERE (${hasCafe} = false OR LOWER(COALESCE(l.target_cafe_slug, '')) = ${cafeSlug})
                  AND (${hasActorEmail} = false OR LOWER(COALESCE(l.admin_email, '')) LIKE ${actorLike})
                  AND (${hasAdminId} = false OR COALESCE(l.admin_id, '') = ${adminId})
                  AND (${hasAction} = false OR l.action = ${action})
                  AND (${hasFrom} = false OR l.created_at >= ${fromIso}::timestamptz)
                  AND (${hasTo} = false OR l.created_at <= ${toIso}::timestamptz)
            `,
            sql`
                SELECT DISTINCT action
                FROM platform_audit_logs
                ORDER BY action ASC
            `,
        ]);

        const totalCount = Number(countRows[0]?.cnt || 0);
        const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

        let rows;
        try {
            rows = await sql`
                SELECT
                    l.id,
                    l.admin_id,
                    l.admin_email,
                    l.action,
                    l.target_cafe_slug,
                    l.ip,
                    l.details,
                    l.before_state,
                    l.after_state,
                    l.reverts_log_id,
                    l.created_at,
                    (
                        SELECT r.id
                        FROM platform_audit_logs r
                        WHERE r.reverts_log_id = l.id
                        ORDER BY r.created_at DESC
                        LIMIT 1
                    ) AS reverted_by_log_id
                FROM platform_audit_logs l
                WHERE (${hasCafe} = false OR LOWER(COALESCE(l.target_cafe_slug, '')) = ${cafeSlug})
                  AND (${hasActorEmail} = false OR LOWER(COALESCE(l.admin_email, '')) LIKE ${actorLike})
                  AND (${hasAdminId} = false OR COALESCE(l.admin_id, '') = ${adminId})
                  AND (${hasAction} = false OR l.action = ${action})
                  AND (${hasFrom} = false OR l.created_at >= ${fromIso}::timestamptz)
                  AND (${hasTo} = false OR l.created_at <= ${toIso}::timestamptz)
                ORDER BY l.created_at DESC, l.id DESC
                LIMIT ${pageSize} OFFSET ${offset}
            `;
        } catch (err) {
            if (err?.code !== '42703') throw err;
            return NextResponse.json(
                { message: 'Audit logs require database migration 014. Run npm run migrate first.' },
                { status: 503 }
            );
        }

        const logs = rows.map((r) => {
            const beforeState = isPlainObject(r.before_state) ? r.before_state : null;
            const afterState = isPlainObject(r.after_state) ? r.after_state : null;
            const revertedByLogId = r.reverted_by_log_id ? String(r.reverted_by_log_id) : null;
            const isReverted = Boolean(revertedByLogId);
            const targetCafeSlug = r.target_cafe_slug ? String(r.target_cafe_slug) : null;
            const actionName = String(r.action || '');

            const isReversible = isReversibleAuditEntry({
                action: actionName,
                beforeState,
                afterState,
                targetCafeSlug,
                revertedByLogId,
                isReverted,
            });

            return {
                id: String(r.id),
                adminId: String(r.admin_id || ''),
                adminEmail: String(r.admin_email || ''),
                action: actionName,
                targetCafeSlug,
                ip: r.ip ? String(r.ip) : null,
                details: String(r.details || ''),
                beforeState,
                afterState,
                revertsLogId: r.reverts_log_id ? String(r.reverts_log_id) : null,
                createdAt: r.created_at,
                isReverted,
                revertedByLogId,
                isReversible,
                is_reverted: isReverted,
                reverted_by_log_id: revertedByLogId,
                is_reversible: isReversible,
            };
        });

        return NextResponse.json({
            logs,
            actions: actionOptionRows.map((a) => String(a.action)).filter(Boolean),
            page,
            pageSize,
            totalCount,
            totalPages,
        });
    } catch (err) {
        captureServerError({ err, route: '/api/superadmin/logs', message: 'Platform global audit logs error' });
        return NextResponse.json({ message: 'Failed to load platform audit logs' }, { status: 500 });
    }
}
