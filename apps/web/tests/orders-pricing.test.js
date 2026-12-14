import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { POST: createOrder } = await import('@/app/api/orders/route.js');

describe('Server-side order price calculation & table scoping', () => {
    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);

        seedTestCafe(dbState, { slug: 'CAFE001', upiId: 'cafe1@okaxis' });
        seedTestCafe(dbState, { slug: 'CAFE002', upiId: 'cafe2@okaxis' });

        dbState.categories.push(
            { id: 'cat-1', name: 'Drinks', cafe_id: 'CAFE001' },
            { id: 'cat-2', name: 'Snacks', cafe_id: 'CAFE002' }
        );
        dbState.menuItems.push(
            { id: 'item-1', name: 'Cold Coffee', price: 150.25, category_id: 'cat-1', cafe_id: 'CAFE001', is_available: true },
            { id: 'item-2', name: 'Masala Chai', price: 45.5, category_id: 'cat-1', cafe_id: 'CAFE001', is_available: true },
            { id: 'item-other', name: 'Cafe2 Burger', price: 299, category_id: 'cat-2', cafe_id: 'CAFE002', is_available: true }
        );
        dbState.tables.push(
            { id: 'tbl-1', table_number: 'T1', cafe_id: 'CAFE001' },
            { id: 'tbl-2', table_number: 'T1', cafe_id: 'CAFE002' }
        );
    });

    it('ignores forged client prices, totals, item names, and paid status', async () => {
        const req = new Request('http://localhost:3000/api/orders', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
            body: JSON.stringify({
                cafeId: 'CAFE001',
                tableId: 'tbl-1',
                paymentMethod: 'counter',
                paymentStatus: 'paid',
                status: 'completed',
                totalAmount: 1,
                items: [
                    { itemId: 'item-1', name: 'Hacked Free Coffee', price: 0.01, quantity: 2 },
                    { itemId: 'item-2', name: 'Hacked Chai', price: 0, quantity: 3 },
                ],
            }),
        });

        const res = await createOrder(req);
        expect(res.status).toBe(201);
        const body = await res.json();

        // 150.25 * 2 + 45.50 * 3 = 300.50 + 136.50 = 437.00
        expect(body.totalAmount).toBe(437);
        expect(body.paymentStatus).toBe('pending');
        expect(body.status).toBe('pending');
        expect(body.items[0].name).toBe('Cold Coffee');
        expect(body.items[0].price).toBe(150.25);
        expect(body.items[1].name).toBe('Masala Chai');
        expect(body.items[1].price).toBe(45.5);
        expect(body.paymentToken).toBeTruthy();
    });

    it('rejects ordering items belonging to a different cafe', async () => {
        const req = new Request('http://localhost:3000/api/orders', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
            body: JSON.stringify({
                cafeId: 'CAFE001',
                tableId: 'tbl-1',
                items: [{ itemId: 'item-other', quantity: 1 }],
            }),
        });

        const res = await createOrder(req);
        expect(res.status).toBe(400);
        expect(dbState.orders).toHaveLength(0);
    });

    it('rejects a tableId belonging to a different cafe', async () => {
        const req = new Request('http://localhost:3000/api/orders', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.12' },
            body: JSON.stringify({
                cafeId: 'CAFE001',
                tableId: 'tbl-2',
                items: [{ itemId: 'item-1', quantity: 1 }],
            }),
        });

        const res = await createOrder(req);
        expect(res.status).toBe(404);
        expect(dbState.orders).toHaveLength(0);
    });

    it('rejects invalid non-integer or out-of-range quantities', async () => {
        const req = new Request('http://localhost:3000/api/orders', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.13' },
            body: JSON.stringify({
                cafeId: 'CAFE001',
                tableId: 'tbl-1',
                items: [{ itemId: 'item-1', quantity: -2 }],
            }),
        });

        const res = await createOrder(req);
        expect(res.status).toBe(400);
    });
});
