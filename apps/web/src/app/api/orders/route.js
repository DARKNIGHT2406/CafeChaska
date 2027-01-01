import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { ensureSchema, getSql, mapOrder } from '@/lib/db';
import { calculateInclusiveGstBreakdown } from '@/lib/gst';
import { verifyDailyOrderCode } from '@/lib/orderCode';
import {
    computeOrderIdempotencyHash,
    deriveScopedRetryOrderToken,
    generateOrderToken,
    hashOrderToken,
    recordPaymentAudit,
} from '@/lib/paymentAudit';
import {
    checkPersistentRateLimit,
    clearPersistentRateLimit,
    enforcePersistentRateLimit,
    getClientIp,
    incrementPersistentRateLimit,
} from '@/lib/rateLimit';
import { buildUpiPaymentPayload, makeOrderPaymentReference } from '@/lib/upi';
import { isCafeAcceptingCustomerOrders } from '@/lib/billing';
import { captureServerError } from '@/lib/logger';

export const runtime = 'nodejs';

const MAX_ORDER_ITEMS = 50;
const MAX_ITEM_QUANTITY = 99;
const UPI_ORDER_EXPIRY_MINUTES = 20;
const DEFAULT_ORDER_RATE_LIMIT_TABLE_MAX = 30;

export function getOrderTableRateLimitMax() {
    const raw = process.env.ORDER_RATE_LIMIT_TABLE_MAX;
    if (raw === undefined || raw === null || String(raw).trim() === '') {
        return DEFAULT_ORDER_RATE_LIMIT_TABLE_MAX;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 1) {
        return DEFAULT_ORDER_RATE_LIMIT_TABLE_MAX;
    }
    return Math.min(Math.floor(parsed), 500);
}

function roundCurrency(value) {
    return Math.round((Number(value) || 0) * 100) / 100;
}

async function buildOrderResponseForExisting(row, cafeInfo, { idempotencyKey, payloadHash }) {
    if (row.idempotency_payload_hash && payloadHash && row.idempotency_payload_hash !== payloadHash) {
        return { conflict: true };
    }
    const order = mapOrder(row);
    const paymentToken = deriveScopedRetryOrderToken({
        row,
        idempotencyKey,
        payloadHash,
    });
    let upiPayload = null;
    if (order.paymentMethod === 'upi' && order.paymentStatus === 'pending' && order.status !== 'cancelled' && cafeInfo?.upi_id) {
        upiPayload = await buildUpiPaymentPayload({
            upiId: cafeInfo.upi_id,
            payeeName: cafeInfo.upi_payee_name || cafeInfo.name,
            cafeName: cafeInfo.name,
            amount: order.totalAmount,
            reference: order.paymentReference || makeOrderPaymentReference(order.id),
            expiresAt: order.expiresAt,
        });
    }
    return {
        conflict: false,
        payload: {
            ...order,
            ...(paymentToken ? { paymentToken } : {}),
            ...(upiPayload ? { upi: upiPayload } : {}),
            deduplicated: true,
        },
    };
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

        if (items.length > MAX_ORDER_ITEMS) {
            return NextResponse.json({ message: `Order cannot exceed ${MAX_ORDER_ITEMS} line items` }, { status: 400 });
        }

        await ensureSchema();
        const sql = getSql();

        const limited =
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'order-create-table',
                identifier: `${cafeId}:${tableId}`,
                maxRequests: getOrderTableRateLimitMax(),
                windowMs: 5 * 60_000,
            })) ||
            (await enforcePersistentRateLimit(sql, request, {
                keyPrefix: 'order-create-ip',
                identifier: cafeId,
                maxRequests: 150,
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
                SELECT slug, name, upi_id, upi_payee_name,
                       COALESCE(order_code_enabled, false) AS order_code_enabled,
                       COALESCE(gst_enabled, false) AS gst_enabled,
                       COALESCE(gstin, '') AS gstin,
                       COALESCE(gst_rate, 5) AS gst_rate
                FROM cafes
                WHERE slug = ${cafeId}
                LIMIT 1
            `,
        ]);

        if (tableRows.length === 0 || cafeRows.length === 0) {
            return NextResponse.json({ message: 'Invalid table for this cafe' }, { status: 404 });
        }

        const cafeInfo = cafeRows[0];
        if (!(await isCafeAcceptingCustomerOrders(sql, cafeId))) {
            return NextResponse.json(
                { message: 'This cafe is temporarily unable to take online orders' },
                { status: 403 }
            );
        }

        const incomingPayloadHash = cleanIdempotencyKey
            ? computeOrderIdempotencyHash({ paymentMethod, customerName, notes, items })
            : '';

        if (cleanIdempotencyKey) {
            const existingOrderRows = await sql`
                SELECT *
                FROM orders
                WHERE cafe_id = ${cafeId}
                  AND table_id = ${tableId}
                  AND idempotency_key = ${cleanIdempotencyKey}
                LIMIT 1
            `;
            if (existingOrderRows.length > 0) {
                const dedup = await buildOrderResponseForExisting(existingOrderRows[0], cafeInfo, {
                    idempotencyKey: cleanIdempotencyKey,
                    payloadHash: incomingPayloadHash,
                });
                if (dedup.conflict) {
                    return NextResponse.json(
                        { message: 'Idempotency key has already been used for a different order payload' },
                        { status: 409 }
                    );
                }
                return NextResponse.json(dedup.payload, { status: 200 });
            }
        }

        const trimmedCafeUpi = String(cafeInfo.upi_id || '').trim();
        if (paymentMethod === 'upi' && !trimmedCafeUpi) {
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

        const requestedIdSet = new Set();
        const qtyByItemId = new Map();
        for (const item of items) {
            const quantity = Number(item?.quantity);
            if (!item?.itemId || typeof item.itemId !== 'string' || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
                return NextResponse.json(
                    { message: `Each item must have a valid itemId and integer quantity between 1 and ${MAX_ITEM_QUANTITY}` },
                    { status: 400 }
                );
            }
            const totalForItem = (qtyByItemId.get(item.itemId) || 0) + quantity;
            if (totalForItem > MAX_ITEM_QUANTITY) {
                return NextResponse.json(
                    { message: `Total quantity per menu item cannot exceed ${MAX_ITEM_QUANTITY}` },
                    { status: 400 }
                );
            }
            qtyByItemId.set(item.itemId, totalForItem);
            requestedIdSet.add(item.itemId);
        }
        const requestedIds = Array.from(requestedIdSet);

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
        const gstBreakdown = calculateInclusiveGstBreakdown({
            totalAmount: computedTotal,
            gstEnabled: Boolean(cafeInfo.gst_enabled),
            gstin: cafeInfo.gstin,
            gstRate: cafeInfo.gst_rate,
        });
        const gstBreakdownJson = gstBreakdown ? JSON.stringify(gstBreakdown) : null;
        const paymentToken = generateOrderToken(id);
        const paymentTokenHash = hashOrderToken(paymentToken);
        const paymentReference = makeOrderPaymentReference(id);
        const expiresAt = paymentMethod === 'upi'
            ? new Date(Date.now() + UPI_ORDER_EXPIRY_MINUTES * 60_000).toISOString()
            : null;

        const cleanNotes = notes ? String(notes).trim().slice(0, 500) : '';
        const cleanCustomerName = customerName ? String(customerName).trim().slice(0, 80) : 'Guest';

        let rows;
        try {
            rows = await sql`
                INSERT INTO orders (
                    id,
                    cafe_id,
                    table_id,
                    table_number,
                    items,
                    total_amount,
                    gst_breakdown,
                    payment_status,
                    payment_method,
                    payment_utr,
                    payment_reference,
                    payment_token_hash,
                    idempotency_key,
                    idempotency_payload_hash,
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
                    ${gstBreakdownJson}::jsonb,
                    'pending',
                    ${paymentMethod},
                    NULL,
                    ${paymentReference},
                    ${paymentTokenHash},
                    ${cleanIdempotencyKey || null},
                    ${cleanIdempotencyKey ? incomingPayloadHash : null},
                    ${expiresAt},
                    'pending',
                    ${cleanNotes},
                    ${cleanCustomerName}
                )
                ON CONFLICT (cafe_id, table_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
                RETURNING *
            `;
        } catch (insertErr) {
            // Backward compatibility when pre-017 schemas run in legacy tests or staggered rollouts
            if (insertErr?.code !== '42703') throw insertErr;
            rows = await sql`
                INSERT INTO orders (
                    id,
                    cafe_id,
                    table_id,
                    table_number,
                    items,
                    total_amount,
                    gst_breakdown,
                    payment_status,
                    payment_method,
                    payment_utr,
                    payment_reference,
                    payment_token_hash,
                    idempotency_key,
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
                    ${gstBreakdownJson}::jsonb,
                    'pending',
                    ${paymentMethod},
                    NULL,
                    ${paymentReference},
                    ${paymentTokenHash},
                    ${cleanIdempotencyKey || null},
                    ${expiresAt},
                    'pending',
                    ${cleanNotes},
                    ${cleanCustomerName}
                )
                ON CONFLICT (cafe_id, table_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
                RETURNING *
            `;
        }

        if (rows.length === 0 && cleanIdempotencyKey) {
            const raceRows = await sql`
                SELECT *
                FROM orders
                WHERE cafe_id = ${cafeId}
                  AND table_id = ${tableId}
                  AND idempotency_key = ${cleanIdempotencyKey}
                LIMIT 1
            `;
            if (raceRows.length > 0) {
                const dedup = await buildOrderResponseForExisting(raceRows[0], cafeInfo, {
                    idempotencyKey: cleanIdempotencyKey,
                    payloadHash: incomingPayloadHash,
                });
                if (dedup.conflict) {
                    return NextResponse.json(
                        { message: 'Idempotency key has already been used for a different order payload' },
                        { status: 409 }
                    );
                }
                return NextResponse.json(dedup.payload, { status: 200 });
            }
        }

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
        return NextResponse.json(responsePayload, { status: 201 });
    } catch (err) {
        captureServerError({ err, route: '/api/orders', message: 'Order Error' });
        return NextResponse.json({ message: 'Failed to place order' }, { status: 500 });
    }
}
