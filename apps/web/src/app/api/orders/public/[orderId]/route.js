import { NextResponse } from 'next/server';
import { ensureSchema, expireStaleUpiOrders, getSql, mapOrder } from '@/lib/db';
import { verifyOrderToken } from '@/lib/paymentAudit';
import { buildUpiPaymentPayload, makeOrderPaymentReference } from '@/lib/upi';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function GET(request, context) {
    try {
        const { orderId } = await context.params;
        const { searchParams } = new URL(request.url);
        const token = request.headers.get('x-order-token') || searchParams.get('token') || '';
        if (!token) {
            return NextResponse.json({ message: 'Order access token is required' }, { status: 401 });
        }

        await ensureSchema();
        const sql = getSql();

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

        const freshRows = await sql`
            SELECT *
            FROM orders
            WHERE id = ${orderId}
            LIMIT 1
        `;
        if (freshRows.length > 0) {
            orderRow = freshRows[0];
        }

        const mapped = mapOrder(orderRow);
        let upiPayload = null;

        let cafeRows;
        try {
            cafeRows = await sql`
                SELECT name, COALESCE(address, '') AS address, logo_url, upi_id, upi_payee_name,
                       COALESCE(gst_enabled, false) AS gst_enabled,
                       COALESCE(gstin, '') AS gstin
                FROM cafes
                WHERE slug = ${mapped.cafeId}
                LIMIT 1
            `;
        } catch (err) {
            if (err?.code !== '42703') throw err;
            cafeRows = await sql`
                SELECT name, logo_url, upi_id, upi_payee_name,
                       COALESCE(gst_enabled, false) AS gst_enabled,
                       COALESCE(gstin, '') AS gstin
                FROM cafes
                WHERE slug = ${mapped.cafeId}
                LIMIT 1
            `;
        }
        const cafe = cafeRows[0];

        if (mapped.paymentMethod === 'upi' && mapped.paymentStatus === 'pending' && mapped.status !== 'cancelled') {
            if (cafe?.upi_id) {
                upiPayload = await buildUpiPaymentPayload({
                    upiId: cafe.upi_id,
                    payeeName: cafe.upi_payee_name || cafe.name,
                    cafeName: cafe.name,
                    amount: mapped.totalAmount,
                    reference: mapped.paymentReference || makeOrderPaymentReference(mapped.id),
                    expiresAt: mapped.expiresAt,
                });
            }
        }

        return NextResponse.json({
            order: mapped,
            ...(cafe ? {
                cafe: {
                    name: cafe.name,
                    address: cafe.address || '',
                    logoUrl: cafe.logo_url || null,
                    gstEnabled: Boolean(cafe.gst_enabled),
                    gstin: cafe.gstin || '',
                },
            } : {}),
            ...(upiPayload ? { upi: upiPayload } : {}),
        }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (err) {
        captureServerError({ err, route: '/api/orders/public/[orderId]', message: 'Public order status error' });
        return NextResponse.json({ message: 'Failed to load order status' }, { status: 500 });
    }
}
