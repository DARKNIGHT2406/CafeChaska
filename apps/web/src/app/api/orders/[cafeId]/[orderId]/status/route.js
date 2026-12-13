import { NextResponse } from 'next/server';
import { ensureSchema, getSql, mapOrder } from '@/lib/db';
import { requireCafeAdmin } from '@/lib/serverAuth';

export const runtime = 'nodejs';

const ALLOWED_STATUSES = ['pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled'];
const ALLOWED_PAYMENT_STATUSES = ['pending', 'paid', 'failed'];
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
        const { cafeId, orderId } = await context.params;
        const auth = await requireCafeAdmin(request, cafeId);
        if (auth.errorResponse) return auth.errorResponse;

        const { status, paymentStatus } = await request.json().catch(() => ({}));

        let nextStatus = null;
        if (status !== undefined) {
            const normalized = status === 'new' ? 'pending' : status;
            if (!ALLOWED_STATUSES.includes(normalized)) {
                return NextResponse.json({ message: 'Invalid order status' }, { status: 400 });
            }
            nextStatus = normalized;
        }

        let nextPaymentStatus = null;
        if (paymentStatus !== undefined) {
            if (!ALLOWED_PAYMENT_STATUSES.includes(paymentStatus)) {
                return NextResponse.json({ message: 'Invalid payment status' }, { status: 400 });
            }
            nextPaymentStatus = paymentStatus;
        }

        if (!nextStatus && !nextPaymentStatus) {
            return NextResponse.json({ message: 'No valid status updates provided' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();

        const currentRows = await sql`
            SELECT status, payment_status
            FROM orders
            WHERE id = ${orderId} AND cafe_id = ${cafeId}
            LIMIT 1
        `;
        if (currentRows.length === 0) {
            return NextResponse.json({ message: 'Order not found for this cafe' }, { status: 404 });
        }

        const currentStatus = currentRows[0].status || 'pending';
        if (nextStatus && !(VALID_TRANSITIONS[currentStatus] || []).includes(nextStatus)) {
            return NextResponse.json(
                { message: `Cannot change order from ${currentStatus} to ${nextStatus}` },
                { status: 400 }
            );
        }
        if (currentStatus === 'cancelled' && nextPaymentStatus === 'paid') {
            return NextResponse.json({ message: 'Cannot mark a cancelled order as paid' }, { status: 400 });
        }

        const rows = await sql`
            UPDATE orders
            SET
                status = COALESCE(${nextStatus}, status),
                payment_status = COALESCE(${nextPaymentStatus}, payment_status),
                updated_at = NOW()
            WHERE id = ${orderId} AND cafe_id = ${cafeId}
            RETURNING *
        `;

        if (rows.length === 0) {
            return NextResponse.json({ message: 'Order not found for this cafe' }, { status: 404 });
        }

        return NextResponse.json(mapOrder(rows[0]));
    } catch (err) {
        console.error('Order Status Update Error:', err);
        return NextResponse.json({ message: 'Failed to update order status' }, { status: 500 });
    }
}
