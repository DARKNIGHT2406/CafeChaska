import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { assignGstInvoiceNumberIfEnabled } from '@/lib/gstInvoice';
import { verifyOrderToken } from '@/lib/paymentAudit';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function POST(request, context) {
    try {
        const { orderId } = await context.params;
        const body = await request.json().catch(() => ({}));
        const token = request.headers.get('x-order-token') || String(body?.token || '');
        if (!token) {
            return NextResponse.json({ message: 'Order access token is required' }, { status: 401 });
        }

        await ensureSchema();
        const sql = getSql();

        const rows = await sql`
            SELECT id, cafe_id, payment_token_hash
            FROM orders
            WHERE id = ${orderId}
            LIMIT 1
        `;
        if (rows.length === 0) {
            return NextResponse.json({ message: 'Order not found' }, { status: 404 });
        }
        const orderRow = rows[0];
        if (!verifyOrderToken(token, orderRow.payment_token_hash)) {
            return NextResponse.json({ message: 'Invalid order access token' }, { status: 403 });
        }

        const result = await assignGstInvoiceNumberIfEnabled(sql, {
            cafeSlug: orderRow.cafe_id,
            orderId: orderRow.id,
        });

        if (result.ineligibleReason) {
            return NextResponse.json(
                {
                    message: 'Tax invoice can only be issued after payment is completed on a non-void order',
                    ...result,
                },
                { status: 409 }
            );
        }

        return NextResponse.json(result);
    } catch (err) {
        captureServerError({ err, route: '/api/orders/public/[orderId]/invoice', message: 'Issue public invoice error' });
        return NextResponse.json({ message: 'Failed to issue invoice number' }, { status: 500 });
    }
}
