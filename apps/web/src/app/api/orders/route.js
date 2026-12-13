import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { ensureSchema, getSql, mapOrder } from '@/lib/db';
import { enforceRateLimit } from '@/lib/rateLimit';

export const runtime = 'nodejs';

const MAX_ORDER_ITEMS = 50;
const MAX_ITEM_QUANTITY = 99;

// POST /api/orders (Public QR customer ordering)
export async function POST(request) {
    try {
        const { cafeId, tableId, items, customerName, notes } = await request.json().catch(() => ({}));

        if (!cafeId || !tableId || !Array.isArray(items) || items.length === 0) {
            return NextResponse.json({ message: 'Missing required order details' }, { status: 400 });
        }

        const limited = enforceRateLimit(request, {
            keyPrefix: 'create-order',
            identifier: `${cafeId}:${tableId}`,
            maxRequests: 30,
            windowMs: 5 * 60_000,
        });
        if (limited) return limited;

        if (items.length > MAX_ORDER_ITEMS) {
            return NextResponse.json({ message: `Order cannot exceed ${MAX_ORDER_ITEMS} line items` }, { status: 400 });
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

        const requestedIds = [];
        for (const item of items) {
            const quantity = Number(item?.quantity);
            if (!item?.itemId || typeof item.itemId !== 'string' || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
                return NextResponse.json(
                    { message: `Each item must have a valid itemId and integer quantity between 1 and ${MAX_ITEM_QUANTITY}` },
                    { status: 400 }
                );
            }
            requestedIds.push(item.itemId);
        }

        const dbItems = await sql`
            SELECT id, name, price
            FROM menu_items
            WHERE cafe_id = ${cafeId} AND id = ANY(${requestedIds}::text[])
        `;
        const dbItemMap = new Map(dbItems.map((row) => [row.id, row]));

        const sanitizedItems = [];
        let computedTotal = 0;

        for (const item of items) {
            const dbItem = dbItemMap.get(item.itemId);
            if (!dbItem) {
                return NextResponse.json({ message: 'One or more menu items were not found for this cafe' }, { status: 400 });
            }
            const quantity = Number(item.quantity);
            const authoritativePrice = Number(dbItem.price);
            computedTotal += authoritativePrice * quantity;
            sanitizedItems.push({
                itemId: dbItem.id,
                name: dbItem.name,
                price: authoritativePrice,
                quantity,
                variant: item.variant ? String(item.variant).slice(0, 60) : undefined,
                notes: item.notes ? String(item.notes).trim().slice(0, 200) : '',
            });
        }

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
                'pending',
                'pending',
                ${notes ? String(notes).trim().slice(0, 500) : ''},
                ${customerName ? String(customerName).trim().slice(0, 80) : 'Guest'}
            )
            RETURNING *
        `;

        return NextResponse.json(mapOrder(rows[0]), { status: 201 });
    } catch (err) {
        console.error('Order Error:', err);
        return NextResponse.json({ message: 'Failed to place order' }, { status: 500 });
    }
}
