import { NextResponse } from 'next/server';
import { ensureSchema, expireStaleUpiOrders, getSql, mapOrder } from '@/lib/db';
import { recordPaymentAudit, verifyOrderToken } from '@/lib/paymentAudit';
import {
    checkPersistentRateLimit,
    enforcePersistentRateLimit,
    getClientIp,
    incrementPersistentRateLimit,
} from '@/lib/rateLimit';
import { isValidUtr, LATE_UTR_GRACE_MINUTES, normalizeUtr } from '@/lib/upi';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function POST(request, context) {
    try {
        const { orderId } = await context.params;
        const body = await request.json().catch(() => ({}));
        const token = request.headers.get('x-order-token') || body.token || '';

        await ensureSchema();
        const sql = getSql();

        const invalidIpLimitOpts = {
            keyPrefix: 'utr-claim-invalid-ip',
            includeIp: true,
            maxRequests: 25,
            windowMs: 15 * 60_000,
        };
        const invalidIpLimited = await checkPersistentRateLimit(sql, request, invalidIpLimitOpts);
        if (invalidIpLimited) return invalidIpLimited;

        if (!token) {
            await incrementPersistentRateLimit(sql, request, invalidIpLimitOpts);
            return NextResponse.json({ message: 'Order access token is required' }, { status: 401 });
        }

        const orderLimited = await enforcePersistentRateLimit(sql, request, {
            keyPrefix: 'utr-claim-order',
            identifier: orderId,
            includeIp: false,
            maxRequests: 10,
            windowMs: 15 * 60_000,
        });
        if (orderLimited) return orderLimited;

        const rows = await sql`
            SELECT *
            FROM orders
            WHERE id = ${orderId}
            LIMIT 1
        `;
        if (rows.length === 0) {
            await incrementPersistentRateLimit(sql, request, invalidIpLimitOpts);
            return NextResponse.json({ message: 'Order not found' }, { status: 404 });
        }

        let orderRow = rows[0];
        if (!verifyOrderToken(token, orderRow.payment_token_hash)) {
            await incrementPersistentRateLimit(sql, request, invalidIpLimitOpts);
            return NextResponse.json({ message: 'Invalid order access token' }, { status: 403 });
        }

        const cafeIpLimited = await enforcePersistentRateLimit(sql, request, {
            keyPrefix: 'utr-claim-ip',
            identifier: orderRow.cafe_id,
            includeIp: true,
            maxRequests: 150,
            windowMs: 15 * 60_000,
        });
        if (cafeIpLimited) return cafeIpLimited;

        await expireStaleUpiOrders(sql, orderRow.cafe_id);
        const freshRows = await sql`
            SELECT
                *,
                (
                    expires_at IS NULL
                    OR expires_at + (${LATE_UTR_GRACE_MINUTES} * INTERVAL '1 minute') < NOW()
                ) AS late_window_closed
            FROM orders
            WHERE id = ${orderId}
            LIMIT 1
        `;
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
        if (wasExpired && orderRow.late_window_closed) {
            return NextResponse.json(
                {
                    message: `Late UTR submissions are only accepted within ${LATE_UTR_GRACE_MINUTES} minutes after expiry. If money was deducted, please contact cafe staff directly.`,
                },
                { status: 410 }
            );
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
              AND (
                  (payment_status = 'pending' AND status <> 'cancelled')
                  OR (
                      payment_status = 'expired'
                      AND expires_at IS NOT NULL
                      AND expires_at + (${LATE_UTR_GRACE_MINUTES} * INTERVAL '1 minute') >= NOW()
                  )
              )
            RETURNING *
        `;

        if (updatedRows.length === 0) {
            return NextResponse.json(
                { message: 'Late UTR submission window has closed or order state changed. Please contact cafe staff.' },
                { status: wasExpired ? 410 : 409 }
            );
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
        captureServerError({ err, route: '/api/orders/public/[orderId]/claim-payment', message: 'Claim payment error' });
        return NextResponse.json({ message: 'Failed to submit payment UTR' }, { status: 500 });
    }
}
