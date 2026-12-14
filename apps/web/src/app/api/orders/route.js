import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { ensureSchema, getSql, mapOrder } from '@/lib/db';
import { verifyDailyOrderCode } from '@/lib/orderCode';
import { generateOrderToken, hashOrderToken, recordPaymentAudit } from '@/lib/paymentAudit';
import {
    checkPersistentRateLimit,
    clearPersistentRateLimit,
    enforcePersistentRateLimit,
    getClientIp,
    incrementPersistentRateLimit,
} from '@/lib/rateLimit';
import { buildUpiPaymentPayload, makeOrderPaymentReference } from '@/lib/upi';

export const runtime = 'nodejs';

const MAX_ORDER_ITEMS = 50;
const MAX_ITEM_QUANTITY = 99;
const UPI_ORDER_EXPIRY_MINUTES = 20;
const IDEMPOTENCY_TTL_MS = 5 * 60_000;
const idempotencyCache = new Map();

function roundCurrency(value) {
    return Math.round((Number(value) || 0) * 100) / 100;
}

function getCachedIdempotentOrder(cacheKey) {
    if (!cacheKey) return null;
    const entry = idempotencyCache.get(cacheKey);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
        idempotencyCache.delete(cacheKey);
        return null;
    }
    return entry.payload;
}

function cacheIdempotentOrder(cacheKey, payload) {
    if (!cacheKey || !payload) return;
    if (idempotencyCache.size >= 1000) {
        const now = Date.now();
        for (const [k, v] of idempotencyCache.entries()) {
            if (v.expiresAt <= now) idempotencyCache.delete(k);
        }
    }
    idempotencyCache.set(cacheKey, { payload, expiresAt: Date.now() + IDEMPOTENCY_TTL_MS });
}

// POST /api/orders (Public QR customer ordering)
export async function POST(request) {
    try {
        const {
            cafeId,
            tableId,
            items,
            customerName,
            notes,
            idempotencyKey,
            orderCode,
            paymentMethod: rawPaymentMethod,
        } = await request.json().catch(() => ({}));

        if (!cafeId || !tableId || !Array.isArray(items) || items.length === 0) {
            return NextResponse.json({ message: 'Missing required order details' }, { status: 400 });
        }

        const paymentMethod = rawPaymentMethod === undefined ? 'counter' : String(rawPaymentMethod).trim().toLowerCase();
        if (!['counter', 'upi'].includes(paymentMethod)) {
            return NextResponse.json({ message: 'Invalid payment method' }, { status: 400 });
        }

        const cleanIdempotencyKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
            ? idempotencyKey.trim().slice(0, 80)
            : '';
        const cacheKey = cleanIdempotencyKey ? `${cafeId}:${tableId}:${paymentMethod}:${cleanIdempotencyKey}` : '';
        const cachedPayload = getCachedIdempotentOrder(cacheKey);
        if (cachedPayload) {
            return NextResponse.json(cachedPayload, { status: 201 });
        }

        if (items.length > MAX_ORDER_ITEMS) {
            return NextResponse.json({ message: `Order cannot exceed ${MAX_ORDER_ITEMS} line items` }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();

        const limited =
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'order-create-table',
                identifier: `${cafeId}:${tableId}`,
                maxRequests: 30,
                windowMs: 5 * 60_000,
            })) ||
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'order-create-ip',
                identifier: cafeId,
                maxRequests: 40,
                windowMs: 5 * 60_000,
            }));
        if (limited) return limited;

        const [tableRows, cafeRows] = await Promise.all([
            sql`
                SELECT id, table_number
                FROM cafe_tables
                WHERE id = ${tableId} AND cafe_id = ${cafeId}
                LIMIT 1
            `,
            sql`
                SELECT slug, name, upi_id, upi_payee_name, COALESCE(order_code_enabled, false) AS order_code_enabled
                FROM cafes
                WHERE slug = ${cafeId}
                LIMIT 1
            `,
        ]);

        if (tableRows.length === 0 || cafeRows.length === 0) {
            return NextResponse.json({ message: 'Invalid table for this cafe' }, { status: 404 });
        }

        const cafeInfo = cafeRows[0];
        if (paymentMethod === 'upi' && !cafeInfo.upi_id) {
            return NextResponse.json({ message: 'Online UPI payment is not available for this cafe' }, { status: 400 });
        }

        if (paymentMethod === 'counter' && cafeInfo.order_code_enabled) {
            const codeTableOpts = {
                keyPrefix: 'order-code-fail-table',
                identifier: `${cafeId}:${tableId}`,
                includeIp: true,
                maxRequests: 8,
                windowMs: 15 * 60_000,
            };
            const codeIpOpts = {
                keyPrefix: 'order-code-fail-ip',
                identifier: cafeId,
                includeIp: true,
                maxRequests: 20,
                windowMs: 15 * 60_000,
            };

            const codeLimited =
                (await checkPersistentRateLimit(sql, request, codeTableOpts)) ||
                (await checkPersistentRateLimit(sql, request, codeIpOpts));
            if (codeLimited) return codeLimited;

            if (!verifyDailyOrderCode(cafeId, orderCode)) {
                await Promise.all([
                    incrementPersistentRateLimit(sql, request, codeTableOpts),
                    incrementPersistentRateLimit(sql, request, codeIpOpts),
                ]);
                return NextResponse.json(
                    { message: "Invalid or missing today's 4-digit cafe order code.", codeRequired: true },
                    { status: 400 }
                );
            }

            await clearPersistentRateLimit(sql, request, codeTableOpts);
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
            SELECT id, name, price, COALESCE(is_available, true) AS is_available
            FROM menu_items
            WHERE cafe_id = ${cafeId} AND id = ANY(${requestedIds}::text[])
        `;
        const dbItemMap = new Map(dbItems.map((row) => [row.id, row]));

        const unavailableItems = [];
        for (const item of items) {
            const dbItem = dbItemMap.get(item.itemId);
            if (!dbItem) {
                return NextResponse.json({ message: 'One or more menu items were not found for this cafe' }, { status: 400 });
            }
            if (dbItem.is_available === false && !unavailableItems.some((u) => u.id === dbItem.id)) {
                unavailableItems.push({ id: dbItem.id, name: dbItem.name });
            }
        }
        if (unavailableItems.length > 0) {
            return NextResponse.json(
                {
                    message: `Sorry, these items are sold out: ${unavailableItems.map((u) => u.name).join(', ')}`,
                    unavailableItemIds: unavailableItems.map((u) => u.id),
                },
                { status: 400 }
            );
        }

        const sanitizedItems = [];
        let computedTotal = 0;

        for (const item of items) {
            const dbItem = dbItemMap.get(item.itemId);
            const quantity = Number(item.quantity);
            const authoritativePrice = roundCurrency(dbItem.price);
            computedTotal = roundCurrency(computedTotal + authoritativePrice * quantity);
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
        const paymentToken = generateOrderToken();
        const paymentTokenHash = hashOrderToken(paymentToken);
        const paymentReference = makeOrderPaymentReference(id);
        const expiresAt = paymentMethod === 'upi'
            ? new Date(Date.now() + UPI_ORDER_EXPIRY_MINUTES * 60_000).toISOString()
            : null;

        const rows = await sql`
            INSERT INTO orders (
                id,
                cafe_id,
                table_id,
                table_number,
                items,
                total_amount,
                payment_status,
                payment_method,
                payment_utr,
                payment_reference,
                payment_token_hash,
                expires_at,
                status,
                notes,
                customer_name
            )
            VALUES (
                ${id},
                ${cafeId},
                ${tableId},
                ${tableNumber},
                ${JSON.stringify(sanitizedItems)}::jsonb,
                ${computedTotal},
                'pending',
                ${paymentMethod},
                NULL,
                ${paymentReference},
                ${paymentTokenHash},
                ${expiresAt},
                'pending',
                ${notes ? String(notes).trim().slice(0, 500) : ''},
                ${customerName ? String(customerName).trim().slice(0, 80) : 'Guest'}
            )
            RETURNING *
        `;

        const order = mapOrder(rows[0]);
        let upiPayload = null;
        if (paymentMethod === 'upi') {
            upiPayload = await buildUpiPaymentPayload({
                upiId: cafeInfo.upi_id,
                payeeName: cafeInfo.upi_payee_name || cafeInfo.name,
                cafeName: cafeInfo.name,
                amount: order.totalAmount,
                reference: paymentReference,
                expiresAt: order.expiresAt,
            });
        }

        await recordPaymentAudit(sql, {
            cafeSlug: cafeId,
            orderId: id,
            action: paymentMethod === 'upi' ? 'upi_order_created' : 'counter_order_created',
            actor: 'customer',
            ip: getClientIp(request),
            details: `amount=${order.totalAmount};method=${paymentMethod};ref=${paymentReference}`,
        });

        const responsePayload = {
            ...order,
            paymentToken,
            ...(upiPayload ? { upi: upiPayload } : {}),
        };
        cacheIdempotentOrder(cacheKey, responsePayload);
        return NextResponse.json(responsePayload, { status: 201 });
    } catch (err) {
        console.error('Order Error:', err);
        return NextResponse.json({ message: 'Failed to place order' }, { status: 500 });
    }
}
