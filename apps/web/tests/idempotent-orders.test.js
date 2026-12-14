import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { hashOrderToken } = await import('@/lib/paymentAudit.js');
const { POST: createOrder } = await import('@/app/api/orders/route.js');
const { GET: getPublicOrder } = await import('@/app/api/orders/public/[orderId]/route.js');

describe('3.1 DB-backed idempotent orders & HMAC order tokens', () => {
    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
        seedTestCafe(dbState, { slug: 'CAFE001', upiId: 'cafe1@okaxis' });
        dbState.menuItems.push({
            id: 'item-1',
            name: 'Cold Coffee',
            price: 120,
            category_id: 'cat-1',
            cafe_id: 'CAFE001',
            is_available: true,
        });
        dbState.tables.push(
            { id: 'tbl-1', table_number: 'T1', cafe_id: 'CAFE001' },
            { id: 'tbl-2', table_number: 'T2', cafe_id: 'CAFE001' }
        );
    });

    it('creates strictly one order row for two concurrent identical requests and returns matching valid paymentToken', async () => {
        const makeReq = () =>
            new Request('http://localhost:3000/api/orders', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.90' },
                body: JSON.stringify({
                    cafeId: 'CAFE001',
                    tableId: 'tbl-1',
                    paymentMethod: 'upi',
                    idempotencyKey: 'concurrent-key-abc',
                    items: [{ itemId: 'item-1', quantity: 2 }],
                }),
            });

        const [res1, res2] = await Promise.all([createOrder(makeReq()), createOrder(makeReq())]);
        expect(res1.status).toBe(201);
        expect([200, 201]).toContain(res2.status);

        const body1 = await res1.json();
        const body2 = await res2.json();

        expect(dbState.orders).toHaveLength(1);
        expect(body1.id).toBe(body2.id);
        expect(body1.paymentToken).toBeTruthy();
        expect(body2.paymentToken).toBe(body1.paymentToken);
        expect(body2.upi?.upiUri).toBeTruthy();

        // Returned token works against public status endpoint
        const statusRes = await getPublicOrder(
            new Request(`http://localhost:3000/api/orders/public/${body2.id}`, {
                headers: { 'x-order-token': body2.paymentToken },
            }),
            { params: Promise.resolve({ orderId: body2.id }) }
        );
        expect(statusRes.status).toBe(200);
    });

    it('continues to verify legacy random payment tokens stored only as SHA-256 hashes', async () => {
        const legacyRandomToken = crypto.randomBytes(24).toString('base64url');
        dbState.orders.push({
            id: 'legacy-order-1',
            cafe_id: 'CAFE001',
            table_id: 'tbl-1',
            table_number: 'T1',
            items: [{ itemId: 'item-1', name: 'Cold Coffee', price: 120, quantity: 1 }],
            total_amount: 120,
            payment_status: 'pending',
            payment_method: 'counter',
            payment_token_hash: hashOrderToken(legacyRandomToken),
            status: 'pending',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
        });

        const res = await getPublicOrder(
            new Request('http://localhost:3000/api/orders/public/legacy-order-1', {
                headers: { 'x-order-token': legacyRandomToken },
            }),
            { params: Promise.resolve({ orderId: 'legacy-order-1' }) }
        );
        expect(res.status).toBe(200);
    });
});
