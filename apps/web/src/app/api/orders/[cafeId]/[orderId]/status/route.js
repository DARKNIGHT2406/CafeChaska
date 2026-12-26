import { NextResponse } from 'next/server';
import { ensureSchema, expireStaleUpiOrders, getSql, mapOrder } from '@/lib/db';
import { requireActiveSubscriptionWrite } from '@/lib/billing';
import { formatVerifiedByActor, PERMISSIONS } from '@/lib/permissions';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { getClientIp } from '@/lib/rateLimit';
import { recordPaymentAudit } from '@/lib/paymentAudit';
import { syncRecipeInventoryOnOrderUpdate } from '@/lib/recipeOrderDeduction';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const ALLOWED_STATUSES = ['pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled'];
const ALLOWED_PAYMENT_STATUSES = ['pending', 'paid', 'failed'];
const KITCHEN_PROGRESS_STATUSES = ['confirmed', 'preparing', 'ready', 'completed'];

const VALID_TRANSITIONS = {
    pending: ['pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled'],
    confirmed: ['confirmed', 'preparing', 'ready', 'completed', 'cancelled'],
    preparing: ['preparing', 'ready', 'completed', 'cancelled'],
    ready: ['ready', 'completed', 'cancelled'],
    completed: ['completed'],
    cancelled: ['cancelled'],
};

export async function PATCH(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const { cafeId, orderId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.ORDERS_MANAGE });
        if (auth.errorResponse) return auth.errorResponse;
        const verifiedActor = formatVerifiedByActor(auth.user, auth.cafe.slug);

        const body = await request.json().catch(() => ({}));
        const action = typeof body.action === 'string' ? body.action.trim() : '';
        const nextStatus = typeof body.status === 'string' ? body.status : undefined;
        const nextPaymentStatus = typeof body.paymentStatus === 'string' ? body.paymentStatus : undefined;
        const ip = getClientIp(request);

        await ensureSchema();
        const sql = getSql();
        const billingErr = await requireActiveSubscriptionWrite(sql, cafeId);
        if (billingErr) return billingErr;
        await expireStaleUpiOrders(sql, cafeId);

        const currentRows = await sql`
            SELECT id, status, payment_status, payment_method, payment_utr, total_amount
            FROM orders
            WHERE id = ${orderId} AND cafe_id = ${cafeId}
            LIMIT 1
        `;
        if (currentRows.length === 0) {
            return NextResponse.json({ message: 'Order not found' }, { status: 404 });
        }

        const current = currentRows[0];

        if (action === 'approve_payment') {
            if (current.payment_status === 'paid') {
                return NextResponse.json({ message: 'Payment has already been verified' }, { status: 409 });
            }
            if (current.status === 'cancelled' || ['expired', 'rejected', 'failed'].includes(current.payment_status)) {
                return NextResponse.json(
                    { message: 'Cannot approve payment for a cancelled, rejected, or expired order' },
                    { status: 409 }
                );
            }

            const approvedRows = await sql`
                UPDATE orders
                SET
                    payment_status = 'paid',
                    status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END,
                    payment_verified_at = NOW(),
                    payment_verified_by = ${verifiedActor},
                    updated_at = NOW()
                WHERE id = ${orderId}
                  AND cafe_id = ${cafeId}
                  AND payment_status IN ('pending', 'claimed')
                  AND status <> 'cancelled'
                RETURNING *
            `;

            if (approvedRows.length === 0) {
                return NextResponse.json(
                    { message: 'Order payment state changed concurrently; please refresh' },
                    { status: 409 }
                );
            }

            await recordPaymentAudit(sql, {
                cafeSlug: cafeId,
                orderId,
                action: 'payment_approved',
                actor: verifiedActor,
                actorUserId: auth.user.id,
                actorName: auth.user.name,
                ip,
                details: current.payment_utr ? `utr:${current.payment_utr}` : `method:${current.payment_method || 'counter'}`,
            });

            const approvedOrder = mapOrder(approvedRows[0]);
            await syncRecipeInventoryOnOrderUpdate({
                sql,
                cafeSlug: cafeId,
                order: approvedOrder,
                actor: verifiedActor,
            });

            return NextResponse.json(approvedOrder);
        }

        if (action === 'reject_payment') {
            if (current.payment_status === 'paid' || current.status === 'completed') {
                return NextResponse.json(
                    { message: 'Cannot reject an already paid or completed order' },
                    { status: 409 }
                );
            }
            if (current.status === 'cancelled' || ['rejected', 'expired'].includes(current.payment_status)) {
                return NextResponse.json(
                    { message: 'Order payment has already been closed or rejected' },
                    { status: 409 }
                );
            }

            const rejectedRows = await sql`
                UPDATE orders
                SET
                    payment_status = 'rejected',
                    status = 'cancelled',
                    payment_verified_at = NOW(),
                    payment_verified_by = ${verifiedActor},
                    updated_at = NOW()
                WHERE id = ${orderId}
                  AND cafe_id = ${cafeId}
                  AND payment_status IN ('pending', 'claimed')
                  AND status NOT IN ('completed', 'cancelled')
                RETURNING *
            `;

            if (rejectedRows.length === 0) {
                return NextResponse.json(
                    { message: 'Order payment state changed concurrently; please refresh' },
                    { status: 409 }
                );
            }

            await recordPaymentAudit(sql, {
                cafeSlug: cafeId,
                orderId,
                action: 'payment_rejected',
                actor: verifiedActor,
                actorUserId: auth.user.id,
                actorName: auth.user.name,
                ip,
                details: current.payment_utr ? `utr:${current.payment_utr}` : 'no-utr',
            });

            const rejectedOrder = mapOrder(rejectedRows[0]);
            await syncRecipeInventoryOnOrderUpdate({
                sql,
                cafeSlug: cafeId,
                order: rejectedOrder,
                actor: verifiedActor,
            });

            return NextResponse.json(rejectedOrder);
        }

        if (action) {
            return NextResponse.json({ message: 'Invalid payment action' }, { status: 400 });
        }

        if (nextStatus !== undefined && !ALLOWED_STATUSES.includes(nextStatus)) {
            return NextResponse.json({ message: 'Invalid order status' }, { status: 400 });
        }
        if (nextPaymentStatus !== undefined && !ALLOWED_PAYMENT_STATUSES.includes(nextPaymentStatus)) {
            return NextResponse.json({ message: 'Invalid payment status' }, { status: 400 });
        }
        if (nextStatus === undefined && nextPaymentStatus === undefined) {
            return NextResponse.json({ message: 'Nothing to update' }, { status: 400 });
        }

        if (nextStatus && !VALID_TRANSITIONS[current.status]?.includes(nextStatus)) {
            return NextResponse.json(
                { message: `Cannot transition order from ${current.status} to ${nextStatus}` },
                { status: 409 }
            );
        }

        const effectivePaymentStatus = nextPaymentStatus ?? current.payment_status;
        if (
            current.payment_method === 'upi' &&
            nextStatus &&
            KITCHEN_PROGRESS_STATUSES.includes(nextStatus) &&
            effectivePaymentStatus !== 'paid'
        ) {
            return NextResponse.json(
                { message: 'Online UPI payment must be verified before moving order to preparing' },
                { status: 400 }
            );
        }

        if (nextPaymentStatus === 'paid' && current.payment_status === 'paid') {
            return NextResponse.json({ message: 'Payment has already been verified' }, { status: 409 });
        }

        if (
            nextPaymentStatus === 'paid' &&
            (current.status === 'cancelled' || ['expired', 'rejected', 'failed'].includes(current.payment_status))
        ) {
            return NextResponse.json(
                { message: 'Cannot mark a cancelled, rejected, or expired order as paid' },
                { status: 409 }
            );
        }

        const markVerified = nextPaymentStatus === 'paid';
        const rows = await sql`
            UPDATE orders
            SET
                status = COALESCE(${nextStatus ?? null}, status),
                payment_status = COALESCE(${nextPaymentStatus ?? null}, payment_status),
                payment_verified_at = CASE WHEN ${markVerified} THEN NOW() ELSE payment_verified_at END,
                payment_verified_by = CASE WHEN ${markVerified} THEN ${verifiedActor} ELSE payment_verified_by END,
                updated_at = NOW()
            WHERE id = ${orderId}
              AND cafe_id = ${cafeId}
              AND status = ${current.status}
              AND payment_status = ${current.payment_status}
            RETURNING *
        `;

        if (rows.length === 0) {
            return NextResponse.json(
                { message: 'Order was updated concurrently; please refresh' },
                { status: 409 }
            );
        }

        if (markVerified || nextStatus === 'cancelled') {
            await recordPaymentAudit(sql, {
                cafeSlug: cafeId,
                orderId,
                action: markVerified ? 'payment_approved' : 'order_cancelled',
                actor: verifiedActor,
                actorUserId: auth.user.id,
                actorName: auth.user.name,
                ip,
                details: `method:${current.payment_method || 'counter'}`,
            });
        }

        const updatedOrder = mapOrder(rows[0]);
        await syncRecipeInventoryOnOrderUpdate({
            sql,
            cafeSlug: cafeId,
            order: updatedOrder,
            actor: verifiedActor,
        });

        return NextResponse.json(updatedOrder);
    } catch (err) {
        captureServerError({ err, route: '/api/orders/[cafeId]/[orderId]/status', message: 'Update order status error' });
        return NextResponse.json({ message: 'Failed to update order status' }, { status: 500 });
    }
}
