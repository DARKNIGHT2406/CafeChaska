import { NextResponse } from 'next/server';
import { ensureSchema, expireStaleUpiOrders, getSql, mapOrder } from '@/lib/db';
import { recordPaymentAudit, verifyOrderToken } from '@/lib/paymentAudit';
import { enforcePersistentRateLimit, getClientIp } from '@/lib/rateLimit';
import { isValidUtr, normalizeUtr } from '@/lib/upi';

export const runtime = 'nodejs';

export async function POST(request, context) {
    try {
        const { orderId } = await context.params;
        const body = await request.json().catch(() => ({}));
        const token = request.headers.get('x-order-token') || body.token || '';
        if (!token) {
            return NextResponse.json({ message: 'Order access token is required' }, { status: 401 });
        }

        await ensureSchema();
        const sql = getSql();

        const limited =
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'utr-claim-order',
                identifier: orderId,
                includeIp: false,
                maxRequests: 10,
                windowMs: 15 * 60_000,
            })) ||
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'utr-claim-ip',
                includeIp: true,
                maxRequests: 25,
                windowMs: 15 * 60_000,
            }));
        if (limited) return limited;

        const rows = await sql`
            SELECT *
            FROM orders
            WHERE id = ${orderId}
            LIMIT 1
        `;
        if (rows.length === 0) {
            return NextResponse.json({ message: 'Order not found' }, { status: 404 });
        }

        let orderRow = rows[0];
        if (!verifyOrderToken(token, orderRow.payment_token_hash)) {
            return NextResponse.json({ message: 'Invalid order access token' }, { status: 403 });
        }

        await expireStaleUpiOrders(sql, orderRow.cafe_id);
        const freshRows = await sql`SELECT * FROM orders WHERE id = ${orderId} LIMIT 1`;
        if (freshRows.length > 0) orderRow = freshRows[0];

        if (orderRow.payment_method !== 'upi') {
            return NextResponse.json({ message: 'This order uses counter payment, not online UPI' }, { status: 400 });
        }
        if (orderRow.payment_status === 'paid') {
            return NextResponse.json({ message: 'Payment has already been verified for this order' }, { status: 409 });
        }
        if (orderRow.payment_status === 'claimed') {
            return NextResponse.json(
                { message: 'A UTR has already been submitted and is waiting for staff verification' },
                { status: 409 }
            );
        }
        if (orderRow.payment_status === 'rejected') {
            return NextResponse.json(
                { message: 'Payment verification was rejected for this order. Please start a new order.' },
                { status: 409 }
            );
        }

        const wasExpired = orderRow.payment_status === 'expired';
        if (orderRow.status === 'cancelled' && !wasExpired) {
            return NextResponse.json({ message: 'This order has been cancelled. Please place a new order.' }, { status: 409 });
        }

        const utr = normalizeUtr(body.utr);
        if (!isValidUtr(utr)) {
            return NextResponse.json({ message: 'Please enter a valid 12-digit UTR number' }, { status: 400 });
        }

        const dupRows = await sql`
            SELECT id
            FROM orders
            WHERE cafe_id = ${orderRow.cafe_id}
              AND payment_utr = ${utr}
              AND id <> ${orderId}
            LIMIT 1
        `;
        if (dupRows.length > 0) {
            await recordPaymentAudit(sql, {
                cafeSlug: orderRow.cafe_id,
                orderId,
                action: 'utr_claim_duplicate',
                actor: 'customer',
                ip: getClientIp(request),
                details: `utr=${utr}`,
            });
            return NextResponse.json(
                { message: 'This UTR has already been used for another order at this cafe' },
                { status: 409 }
            );
        }

        const updatedRows = await sql`
            UPDATE orders
            SET
                payment_utr = ${utr},
                payment_status = 'claimed',
                status = CASE WHEN payment_status = 'expired' THEN 'pending' ELSE status END,
                payment_claimed_at = COALESCE(payment_claimed_at, NOW()),
                updated_at = NOW()
            WHERE id = ${orderId}
              AND cafe_id = ${orderRow.cafe_id}
              AND payment_method = 'upi'
              AND payment_status IN ('pending', 'expired')
              AND (status <> 'cancelled' OR payment_status = 'expired')
            RETURNING *
        `;

        if (updatedRows.length === 0) {
            return NextResponse.json({ message: 'Unable to record UTR for this order state' }, { status: 409 });
        }

        await recordPaymentAudit(sql, {
            cafeSlug: orderRow.cafe_id,
            orderId,
            action: wasExpired ? 'late_utr_claimed' : 'utr_claimed',
            actor: 'customer',
            ip: getClientIp(request),
            details: wasExpired ? `utr=${utr};late=true` : `utr=${utr}`,
        });

        return NextResponse.json({ order: mapOrder(updatedRows[0]) });
    } catch (err) {
        if (err?.code === '23505') {
            return NextResponse.json(
                { message: 'This UTR has already been used for another order at this cafe' },
                { status: 409 }
            );
        }
        console.error('Claim payment error:', err);
        return NextResponse.json({ message: 'Failed to submit payment UTR' }, { status: 500 });
    }
}
