import crypto from 'crypto';
import { getJwtSecret } from '@/lib/serverAuth';

export function generateOrderToken(orderId) {
    if (orderId) {
        return crypto
            .createHmac('sha256', `${getJwtSecret()}:order-token`)
            .update(String(orderId), 'utf8')
            .digest('base64url');
    }
    return crypto.randomBytes(24).toString('base64url');
}

export function deriveVerifiedOrderTokenForRetry(orderId, expectedHash) {
    if (!orderId || !expectedHash) return '';
    try {
        const candidate = generateOrderToken(orderId);
        return verifyOrderToken(candidate, expectedHash) ? candidate : '';
    } catch {
        return '';
    }
}

export function hashOrderToken(token) {
    if (typeof token !== 'string' || !token) return '';
    return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function verifyOrderToken(suppliedToken, expectedHash) {
    if (typeof suppliedToken !== 'string' || !suppliedToken || typeof expectedHash !== 'string' || !expectedHash) {
        return false;
    }
    const suppliedHash = hashOrderToken(suppliedToken);
    const a = Buffer.from(suppliedHash, 'utf8');
    const b = Buffer.from(expectedHash, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

export async function recordPaymentAudit(
    sql,
    { cafeSlug, orderId, action, actor, actorUserId = '', actorName = '', ip, details = '' }
) {
    try {
        await sql`
            INSERT INTO payment_audit_logs (id, cafe_slug, order_id, action, actor, actor_user_id, actor_name, ip, details)
            VALUES (
                ${crypto.randomUUID()},
                ${cafeSlug},
                ${orderId},
                ${String(action).slice(0, 64)},
                ${String(actor).slice(0, 80)},
                ${String(actorUserId || '').slice(0, 80)},
                ${String(actorName || '').slice(0, 80)},
                ${String(ip || 'unknown').slice(0, 80)},
                ${String(details || '').slice(0, 200)}
            )
        `;
    } catch (err) {
        if (err?.code === '42703') {
            await sql`
                INSERT INTO payment_audit_logs (id, cafe_slug, order_id, action, actor, ip, details)
                VALUES (
                    ${crypto.randomUUID()},
                    ${cafeSlug},
                    ${orderId},
                    ${String(action).slice(0, 64)},
                    ${String(actor).slice(0, 64)},
                    ${String(ip || 'unknown').slice(0, 80)},
                    ${String(details || '').slice(0, 200)}
                )
            `.catch(() => {});
            return;
        }
        console.error('Payment audit log write failed:', err?.code || 'unknown');
    }
}

export async function recordUpiSettingsAudit(
    sql,
    {
        cafeSlug,
        actorUserId = '',
        actorName = '',
        oldUpiId = '',
        newUpiId = '',
        oldPayeeName = '',
        newPayeeName = '',
        ip,
        success,
        reason = '',
    }
) {
    try {
        await sql`
            INSERT INTO upi_settings_audit_logs (
                id, cafe_slug, actor_user_id, actor_name, old_upi_id, new_upi_id, old_payee_name, new_payee_name, ip, success, reason
            )
            VALUES (
                ${crypto.randomUUID()},
                ${cafeSlug},
                ${String(actorUserId || '').slice(0, 80)},
                ${String(actorName || '').slice(0, 80)},
                ${String(oldUpiId || '').slice(0, 120)},
                ${String(newUpiId || '').slice(0, 120)},
                ${String(oldPayeeName || '').slice(0, 60)},
                ${String(newPayeeName || '').slice(0, 60)},
                ${String(ip || 'unknown').slice(0, 80)},
                ${Boolean(success)},
                ${String(reason || '').slice(0, 64)}
            )
        `;
    } catch (err) {
        if (err?.code === '42703') {
            await sql`
                INSERT INTO upi_settings_audit_logs (
                    id, cafe_slug, old_upi_id, new_upi_id, old_payee_name, new_payee_name, ip, success, reason
                )
                VALUES (
                    ${crypto.randomUUID()},
                    ${cafeSlug},
                    ${String(oldUpiId || '').slice(0, 120)},
                    ${String(newUpiId || '').slice(0, 120)},
                    ${String(oldPayeeName || '').slice(0, 60)},
                    ${String(newPayeeName || '').slice(0, 60)},
                    ${String(ip || 'unknown').slice(0, 80)},
                    ${Boolean(success)},
                    ${String(reason || '').slice(0, 64)}
                )
            `.catch(() => {});
            return;
        }
        console.error('UPI settings audit log write failed:', err?.code || 'unknown');
    }
}
