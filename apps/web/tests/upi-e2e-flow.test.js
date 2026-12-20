import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createInMemoryPostgres } from './helpers/pgliteAdapter.js';
import { splitSqlStatements } from '../scripts/migrate.mjs';

let activeSql;

vi.mock('@/lib/db', async () => {
    const actual = await vi.importActual('@/lib/db');
    return {
        ...actual,
        getSql: () => activeSql,
        ensureSchema: async () => undefined,
    };
});

const { POST: loginRoute } = await import('@/app/api/auth/login/route.js');
const { PATCH: patchCafeUpi, PUT: putCafeUpi } = await import('@/app/api/cafe/upi/route.js');
const { GET: getPublicTable } = await import('@/app/api/tables/[id]/[tableId]/route.js');
const { POST: placeCustomerOrder } = await import('@/app/api/orders/route.js');
const { POST: claimPayment } = await import('@/app/api/orders/public/[orderId]/claim-payment/route.js');
const { PATCH: adminOrderStatus } = await import('@/app/api/orders/[cafeId]/[orderId]/status/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sql001 = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
const sql003 = fs.readFileSync(path.join(migrationsDir, '003_cafe_users_and_roles.sql'), 'utf8');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeReq(url, { method = 'POST', token, orderToken, body, includeOrigin = true, ip = '203.0.113.10' } = {}) {
    const headers = new Headers({ 'x-forwarded-for': ip });
    if (includeOrigin) headers.set('origin', 'http://localhost:3000');
    if (token) headers.set('cookie', `token=${token}`);
    if (orderToken) headers.set('x-order-token', orderToken);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

describe('Ticket 3: Online UPI Settings -> Checkout Visibility -> Order -> Late/Live UTR -> Admin Approval (PGlite)', () => {
    let pg;
    let ownerToken;

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        for (const stmt of splitSqlStatements(sql001)) await activeSql.query(stmt);

        const oldHash = bcrypt.hashSync('OldOwnerPassword123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version)
            VALUES ('cafe-upi', 'CAFE_UPI', 'Masala House', ${oldHash}, 1)
        `;
        await activeSql`
            INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data)
            VALUES ('tbl-upi-1', 'T1', 'CAFE_UPI', 'qr')
        `;
        await activeSql`
            INSERT INTO categories (id, name, cafe_id)
            VALUES ('cat-upi-1', 'Beverages', 'CAFE_UPI')
        `;
        await activeSql`
            INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available)
            VALUES ('item-upi-1', 'Cold Coffee', 150, 'cat-upi-1', 'CAFE_UPI', true)
        `;

        for (const stmt of splitSqlStatements(sql003)) await activeSql.query(stmt);

        // Simulate password updated in cafe_users ONLY, differing from older cafes.password
        const newOwnerHash = bcrypt.hashSync('RotatedOwnerPass123!', 4);
        await activeSql`
            UPDATE cafe_users
            SET password_hash = ${newOwnerHash}
            WHERE cafe_id = 'CAFE_UPI' AND role = 'owner'
        `;

        const loginRes = await loginRoute(
            makeReq('http://localhost:3000/api/auth/login', {
                body: { cafeId: 'CAFE_UPI', password: 'RotatedOwnerPass123!' },
            })
        );
        expect(loginRes.status).toBe(200);
        ownerToken = extractCookieToken(loginRes);
    }, 30_000);

    afterAll(async () => {
        await pg?.close();
    });

    it('supports PUT and PATCH /api/cafe/upi with rotated password + origin check, hides/shows checkout UPI, handles live + late UTR, and approves to paid', async () => {
        // Without Origin header -> 403
        const noOrigin = await putCafeUpi(
            makeReq('http://localhost:3000/api/cafe/upi', {
                method: 'PUT',
                token: ownerToken,
                includeOrigin: false,
                body: { upiId: 'shop@ybl', upiPayeeName: 'Shop', currentPassword: 'RotatedOwnerPass123!' },
            })
        );
        expect(noOrigin.status).toBe(403);

        // Before saving UPI ID -> checkout reports upiEnabled = false & UPI order fails cleanly
        const tableBefore = await getPublicTable(
            new Request('http://localhost:3000/api/tables/CAFE_UPI/tbl-upi-1'),
            { params: Promise.resolve({ id: 'CAFE_UPI', tableId: 'tbl-upi-1' }) }
        );
        expect((await tableBefore.json()).upiEnabled).toBe(false);

        const blockedUpi = await placeCustomerOrder(
            makeReq('http://localhost:3000/api/orders', {
                body: {
                    cafeId: 'CAFE_UPI',
                    tableId: 'tbl-upi-1',
                    paymentMethod: 'upi',
                    items: [{ itemId: 'item-upi-1', quantity: 1 }],
                },
            })
        );
        expect(blockedUpi.status).toBe(400);

        // Save UPI via PUT using rotated cafe_users password -> 200
        const savePut = await putCafeUpi(
            makeReq('http://localhost:3000/api/cafe/upi', {
                method: 'PUT',
                token: ownerToken,
                body: {
                    upiId: 'masala@okaxis',
                    upiPayeeName: 'Masala House',
                    currentPassword: 'RotatedOwnerPass123!',
                },
            })
        );
        expect(savePut.status).toBe(200);
        const savePutJson = await savePut.json();
        expect(savePutJson.cafe.upiId).toBe('masala@okaxis');
        expect(savePutJson.previewUpi.upiUri).toContain('am=1.00');

        // Checkout table lookup exposes upiEnabled = true
        const tableAfter = await getPublicTable(
            new Request('http://localhost:3000/api/tables/CAFE_UPI/tbl-upi-1'),
            { params: Promise.resolve({ id: 'CAFE_UPI', tableId: 'tbl-upi-1' }) }
        );
        const tData = await tableAfter.json();
        expect(tData.upiEnabled).toBe(true);
        expect(tData.upiId).toBe('masala@okaxis');

        // Customer places UPI order with forged client price/total -> server uses DB price (300.00)
        const orderRes = await placeCustomerOrder(
            makeReq('http://localhost:3000/api/orders', {
                body: {
                    cafeId: 'CAFE_UPI',
                    tableId: 'tbl-upi-1',
                    paymentMethod: 'upi',
                    totalAmount: 1,
                    items: [{ itemId: 'item-upi-1', quantity: 2 }],
                },
            })
        );
        expect(orderRes.status).toBe(201);
        const created = await orderRes.json();
        expect(created.totalAmount).toBe(300);
        expect(created.paymentStatus).toBe('pending');
        expect(created.upi.upiUri).toContain('pa=masala%40okaxis');
        expect(created.upi.upiUri).toContain('pn=Masala%20House');
        expect(created.upi.upiUri).toContain('am=300.00');
        expect(created.upi.upiUri).toContain('cu=INR');
        expect(created.upi.qrCodeData.startsWith('data:image/png;base64,')).toBe(true);

        // Customer submits 12-digit UTR -> status becomes 'claimed' (never 'paid')
        const claimRes = await claimPayment(
            makeReq(`http://localhost:3000/api/orders/public/${created.id}/claim-payment`, {
                orderToken: created.paymentToken,
                body: { utr: '512345678901' },
            }),
            { params: Promise.resolve({ orderId: created.id }) }
        );
        expect(claimRes.status).toBe(200);
        expect((await claimRes.json()).order.paymentStatus).toBe('claimed');

        // Admin approves payment -> becomes 'paid'
        const approveRes = await adminOrderStatus(
            makeReq(`http://localhost:3000/api/orders/CAFE_UPI/${created.id}/status`, {
                method: 'PATCH',
                token: ownerToken,
                body: { action: 'approve_payment' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE_UPI', orderId: created.id }) }
        );
        expect(approveRes.status).toBe(200);
        expect((await approveRes.json()).paymentStatus).toBe('paid');

        // Second UPI order expires, then customer submits late UTR within 30m grace -> accepted as 'claimed' -> duplicate UTR blocked (409)
        const order2Res = await placeCustomerOrder(
            makeReq('http://localhost:3000/api/orders', {
                ip: '203.0.113.11',
                body: {
                    cafeId: 'CAFE_UPI',
                    tableId: 'tbl-upi-1',
                    paymentMethod: 'upi',
                    items: [{ itemId: 'item-upi-1', quantity: 1 }],
                },
            })
        );
        expect(order2Res.status).toBe(201);
        const order2 = await order2Res.json();

        await activeSql`
            UPDATE orders
            SET expires_at = NOW() - INTERVAL '5 minutes'
            WHERE id = ${order2.id}
        `;

        // Duplicate UTR blocked (409)
        const dupRes = await claimPayment(
            makeReq(`http://localhost:3000/api/orders/public/${order2.id}/claim-payment`, {
                orderToken: order2.paymentToken,
                body: { utr: '512345678901' },
            }),
            { params: Promise.resolve({ orderId: order2.id }) }
        );
        expect(dupRes.status).toBe(409);

        // Fresh late UTR within 30m grace window revives order to 'claimed'
        const lateOkRes = await claimPayment(
            makeReq(`http://localhost:3000/api/orders/public/${order2.id}/claim-payment`, {
                orderToken: order2.paymentToken,
                body: { utr: '512345678999' },
            }),
            { params: Promise.resolve({ orderId: order2.id }) }
        );
        expect(lateOkRes.status).toBe(200);
        expect((await lateOkRes.json()).order.paymentStatus).toBe('claimed');

        // Update via PATCH to clear UPI ID disables UPI cleanly
        const clearPatch = await patchCafeUpi(
            makeReq('http://localhost:3000/api/cafe/upi', {
                method: 'PATCH',
                token: ownerToken,
                body: { upiId: '', upiPayeeName: '', currentPassword: 'RotatedOwnerPass123!' },
            })
        );
        expect(clearPatch.status).toBe(200);
        expect((await clearPatch.json()).cafe.upiEnabled).toBe(false);
    });
});
