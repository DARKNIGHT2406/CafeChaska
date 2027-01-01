import crypto from 'crypto';
import { getJwtSecret } from '@/lib/serverAuth';

export const MIN_IDEMPOTENCY_KEY_LENGTH = 16;
export const ORDER_RETRY_TOKEN_WINDOW_MS = 10 * 60_000;

export function generateOrderToken(orderId) {
    if (orderId) {
        return crypto
            .createHmac('sha256', `${getJwtSecret()}:order-token`)
            .update(String(orderId), 'utf8')
            .digest('base64url');
    }
    return crypto.randomBytes(24).toString('base64url');
}

export function isHighEntropyIdempotencyKey(key) {
    if (typeof key !== 'string') return false;
    const trimmed = key.trim();
    if (trimmed.length < MIN_IDEMPOTENCY_KEY_LENGTH) return false;
    if (/\s/.test(trimmed)) return false;
    return new Set(trimmed).size >= 6;
}

/**
 * Computes a canonical SHA-256 hash of the order request payload so idempotency retries
 * with altered items, quantities, payment method, customer name, or notes can be rejected (409).
 */
export function computeOrderIdempotencyHash({ paymentMethod = 'counter', customerName = 'Guest', notes = '', items = [] }) {
    const normalizedItems = (Array.isArray(items) ? items : [])
        .map((item) => ({
            itemId: String(item?.itemId || ''),
            quantity: Number(item?.quantity) || 0,
            variant: item?.variant ? String(item.variant).slice(0, 60) : '',
            notes: item?.notes ? String(item.notes).trim().slice(0, 200) : '',
        }))
        .sort((a, b) =>
            a.itemId.localeCompare(b.itemId) ||
            a.variant.localeCompare(b.variant) ||
            a.notes.localeCompare(b.notes) ||
            a.quantity - b.quantity
        );

    const canonical = {
        paymentMethod: String(paymentMethod || 'counter').trim().toLowerCase(),
        customerName: String(customerName || '').trim().slice(0, 80) || 'Guest',
        notes: String(notes || '').trim().slice(0, 500),
        items: normalizedItems,
    };

    return crypto.createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

function constantTimeStringEqual(aStr, bStr) {
    if (typeof aStr !== 'string' || !aStr || typeof bStr !== 'string' || !bStr) return false;
    const a = Buffer.from(aStr, 'utf8');
    const b = Buffer.from(bStr, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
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

/**
 * Only re-derives paymentToken on an idempotent retry when:
 * 1) the idempotency key has sufficient length/entropy (>=16 non-space chars),
 * 2) the canonical payload hash stored on creation matches the incoming retry payload, and
 * 3) the order is still within the short network-retry window (10 minutes).
 */
export function deriveScopedRetryOrderToken({ row, idempotencyKey, payloadHash, nowMs = Date.now() }) {
    if (!row?.id || !row?.payment_token_hash) return '';
    if (!isHighEntropyIdempotencyKey(idempotencyKey)) return '';
    if (!constantTimeStringEqual(String(row.idempotency_payload_hash || ''), String(payloadHash || ''))) {
        return '';
    }
    const createdAtMs = new Date(row.created_at).getTime();
    const ageMs = nowMs - createdAtMs;
    if (!Number.isFinite(ageMs) || ageMs < -60_000 || ageMs > ORDER_RETRY_TOKEN_WINDOW_MS) {
        return '';
    }
    return deriveVerifiedOrderTokenForRetry(row.id, row.payment_token_hash);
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
