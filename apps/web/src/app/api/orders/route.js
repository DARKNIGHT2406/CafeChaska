import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { ensureSchema, getSql, mapOrder } from '@/lib/db';

export const runtime = 'nodejs';

const ALLOWED_PAYMENT_STATUSES = ['pending', 'paid', 'failed'];

export async function POST(request) {
    try {
        const { cafeId, tableId, items, customerName, notes, paymentStatus } = await request.json();

        if (!cafeId || !tableId || !Array.isArray(items) || items.length === 0) {
            return NextResponse.json({ message: 'Missing required order details' }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();

        const tableRows = await sql`
            SELECT id, table_number
            FROM cafe_tables
            WHERE id = ${tableId} AND cafe_id = ${cafeId}
            LIMIT 1
        `;
        if (tableRows.length === 0) {
            return NextResponse.json({ message: 'Invalid table for this cafe' }, { status: 404 });
        }

        const sanitizedItems = [];
        let computedTotal = 0;

        for (const item of items) {
            const quantity = Number(item.quantity);
            const price = Number(item.price);
            if (!item.itemId || !item.name || !Number.isFinite(quantity) || quantity < 1 || !Number.isFinite(price) || price < 0) {
                return NextResponse.json({ message: 'Invalid item details in order' }, { status: 400 });
            }
            computedTotal += price * quantity;
            sanitizedItems.push({
                itemId: String(item.itemId),
                name: String(item.name),
                price,
                quantity,
                variant: item.variant ? String(item.variant) : undefined,
                notes: item.notes ? String(item.notes).trim() : '',
            });
        }

        const safePaymentStatus = ALLOWED_PAYMENT_STATUSES.includes(paymentStatus) ? paymentStatus : 'pending';
        const id = crypto.randomUUID();
        const tableNumber = tableRows[0].table_number;

        const rows = await sql`
            INSERT INTO orders (
                id, cafe_id, table_id, table_number, items, total_amount, payment_status, status, notes, customer_name
            )
            VALUES (
                ${id},
                ${cafeId},
                ${tableId},
                ${tableNumber},
                ${JSON.stringify(sanitizedItems)}::jsonb,
                ${computedTotal},
                ${safePaymentStatus},
                'pending',
                ${notes ? String(notes).trim() : ''},
                ${customerName ? String(customerName).trim() : 'Guest'}
            )
            RETURNING *
        `;

        return NextResponse.json(mapOrder(rows[0]), { status: 201 });
    } catch (err) {
        console.error('Order Error:', err);
        return NextResponse.json({ message: 'Failed to place order', error: err.message }, { status: 500 });
    }
}
