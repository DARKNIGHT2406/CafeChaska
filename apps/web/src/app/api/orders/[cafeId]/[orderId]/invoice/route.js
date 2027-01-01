import { NextResponse } from 'next/server';
import { ensureSchema, getSql } from '@/lib/db';
import { assignGstInvoiceNumberIfEnabled } from '@/lib/gstInvoice';
import { PERMISSIONS } from '@/lib/permissions';
import { requireAuth, verifySameOrigin } from '@/lib/serverAuth';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

export async function POST(request, context) {
    try {
        const originErr = verifySameOrigin(request);
        if (originErr) return originErr;

        const { cafeId, orderId } = await context.params;
        const auth = await requireAuth(request, { cafeId, permission: PERMISSIONS.ORDERS_VIEW });
        if (auth.errorResponse) return auth.errorResponse;

        await ensureSchema();
        const sql = getSql();

        const checkRows = await sql`
            SELECT id FROM orders WHERE id = ${orderId} AND cafe_id = ${auth.cafe.slug} LIMIT 1
        `;
        if (checkRows.length === 0) {
            return NextResponse.json({ message: 'Order not found' }, { status: 404 });
        }

        const result = await assignGstInvoiceNumberIfEnabled(sql, {
            cafeSlug: auth.cafe.slug,
            orderId,
        });

        if (result.ineligibleReason) {
            return NextResponse.json(
                {
                    message: 'Tax invoice can only be issued for paid, non-void orders',
                    ...result,
                },
                { status: 409 }
            );
        }

        return NextResponse.json(result);
    } catch (err) {
        captureServerError({ err, route: '/api/orders/[cafeId]/[orderId]/invoice', message: 'Issue cafe invoice error' });
        return NextResponse.json({ message: 'Failed to issue invoice number' }, { status: 500 });
    }
}
