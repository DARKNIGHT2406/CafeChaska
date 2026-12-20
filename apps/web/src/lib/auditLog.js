import crypto from 'crypto';

/**
 * Best-effort structured audit logging for cafe tenant events (never throws or leaks secrets).
 */
export async function recordCafeAudit(
    sql,
    {
        cafeSlug,
        actorUserId = '',
        actorName = '',
        actorRole = '',
        action,
        targetType = '',
        targetId = '',
        ip = 'unknown',
        details = '',
    }
) {
    try {
        await sql`
            INSERT INTO cafe_audit_logs (
                id, cafe_slug, actor_user_id, actor_name, actor_role,
                action, target_type, target_id, ip, details
            )
            VALUES (
                ${crypto.randomUUID()},
                ${String(cafeSlug || '').slice(0, 80)},
                ${String(actorUserId || '').slice(0, 80)},
                ${String(actorName || '').slice(0, 80)},
                ${String(actorRole || '').slice(0, 32)},
                ${String(action || 'unknown').slice(0, 64)},
                ${String(targetType || '').slice(0, 48)},
                ${String(targetId || '').slice(0, 80)},
                ${String(ip || 'unknown').slice(0, 80)},
                ${String(details || '').slice(0, 240)}
            )
        `;
    } catch (err) {
        if (err?.code === '42P01') return;
        console.error('Cafe audit log write failed:', err?.code || 'unknown');
    }
}
