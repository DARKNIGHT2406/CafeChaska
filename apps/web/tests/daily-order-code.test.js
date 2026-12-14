import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { deriveDailyOrderCode } = await import('@/lib/orderCode.js');
const { POST: createOrder } = await import('@/app/api/orders/route.js');

describe('2.5 Optional daily 4-digit order code for counter orders', () => {
    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);

        const c1 = seedTestCafe(dbState, { slug: 'CAFE001', upiId: 'cafe1@okaxis' });
        c1.order_code_enabled = true;

        const c2 = seedTestCafe(dbState, { slug: 'CAFE002', upiId: 'cafe2@okaxis' });
        c2.order_code_enabled = false;

        dbState.menuItems.push(
            { id: 'item-1', name: 'Chai', price: 30, category_id: 'cat-1', cafe_id: 'CAFE001', is_available: true },
            { id: 'item-2', name: 'Coffee', price: 80, category_id: 'cat-2', cafe_id: 'CAFE002', is_available: true }
        );
        dbState.tables.push(
            { id: 'tbl-1', table_number: 'T1', cafe_id: 'CAFE001' },
            { id: 'tbl-2', table_number: 'T1', cafe_id: 'CAFE002' }
        );
    });

    it('changes daily in Asia/Kolkata timezone and stays consistent within same IST day', () => {
        const beforeMidnightIst = new Date('2026-06-15T18:29:00.000Z'); // 23:59 IST on June 15
        const afterMidnightIst = new Date('2026-06-15T18:31:00.000Z');  // 00:01 IST on June 16
        const code1 = deriveDailyOrderCode('CAFE001', beforeMidnightIst);
        const code2 = deriveDailyOrderCode('CAFE001', afterMidnightIst);
        expect(code1).toMatch(/^\d{4}$/);
        expect(code2).toMatch(/^\d{4}$/);
        expect(code1).not.toBe(code2);
    });

    it('requires today order code for counter orders when enabled, rate-limits wrong guesses, and allows UPI orders without it', async () => {
        // Counter order without code -> 400
        const missingRes = await createOrder(
            new Request('http://localhost:3000/api/orders', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.70' },
                body: JSON.stringify({
                    cafeId: 'CAFE001',
                    tableId: 'tbl-1',
                    paymentMethod: 'counter',
                    items: [{ itemId: 'item-1', quantity: 1 }],
                }),
            })
        );
        expect(missingRes.status).toBe(400);

        // Wrong guesses hit rate limit after 8 attempts
        for (let i = 0; i < 8; i++) {
            const wrongRes = await createOrder(
                new Request('http://localhost:3000/api/orders', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.71' },
                    body: JSON.stringify({
                        cafeId: 'CAFE001',
                        tableId: 'tbl-1',
                        paymentMethod: 'counter',
                        orderCode: '9999',
                        items: [{ itemId: 'item-1', quantity: 1 }],
                    }),
                })
            );
            expect([400, 429]).toContain(wrongRes.status);
        }

        const rateLimited = await createOrder(
            new Request('http://localhost:3000/api/orders', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.71' },
                body: JSON.stringify({
                    cafeId: 'CAFE001',
                    tableId: 'tbl-1',
                    paymentMethod: 'counter',
                    orderCode: deriveDailyOrderCode('CAFE001'),
                    items: [{ itemId: 'item-1', quantity: 1 }],
                }),
            })
        );
        expect(rateLimited.status).toBe(429);

        // Valid code on fresh table/IP succeeds
        const validCodeRes = await createOrder(
            new Request('http://localhost:3000/api/orders', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.72' },
                body: JSON.stringify({
                    cafeId: 'CAFE001',
                    tableId: 'tbl-1',
                    paymentMethod: 'counter',
                    orderCode: deriveDailyOrderCode('CAFE001'),
                    items: [{ itemId: 'item-1', quantity: 1 }],
                }),
            })
        );
        expect(validCodeRes.status).toBe(201);

        // UPI order works without code
        const upiRes = await createOrder(
            new Request('http://localhost:3000/api/orders', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.73' },
                body: JSON.stringify({
                    cafeId: 'CAFE001',
                    tableId: 'tbl-1',
                    paymentMethod: 'upi',
                    items: [{ itemId: 'item-1', quantity: 1 }],
                }),
            })
        );
        expect(upiRes.status).toBe(201);

        // Disabled cafe allows counter orders without code (default off)
        const offCafeRes = await createOrder(
            new Request('http://localhost:3000/api/orders', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.74' },
                body: JSON.stringify({
                    cafeId: 'CAFE002',
                    tableId: 'tbl-2',
                    paymentMethod: 'counter',
                    items: [{ itemId: 'item-2', quantity: 1 }],
                }),
            })
        );
        expect(offCafeRes.status).toBe(201);
    });
});
