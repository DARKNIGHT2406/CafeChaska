import { describe, it, expect, beforeEach, vi } from 'vitest';
import { calculateInclusiveGstBreakdown, validateGstConfig } from '@/lib/gst.js';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { POST: placeOrder } = await import('@/app/api/orders/route.js');

describe('GST-inclusive calculation & server persistence', () => {
    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
        const cafe = seedTestCafe(dbState, { slug: 'CAFE001', name: 'Chaska Brew' });
        cafe.gst_enabled = true;
        cafe.gstin = '29ABCDE1234F1Z5';
        cafe.gst_rate = 5;

        dbState.tables.push({ id: 'tbl-1', cafe_id: 'CAFE001', table_number: 'T1' });
        dbState.menuItems.push({
            id: 'item-1',
            cafe_id: 'CAFE001',
            name: 'Cold Coffee',
            price: 105,
            is_available: true,
        });
    });

    it('calculates GST-inclusive CGST/SGST without rounding drift', () => {
        const res = calculateInclusiveGstBreakdown({
            totalAmount: 105,
            gstEnabled: true,
            gstin: '29ABCDE1234F1Z5',
            gstRate: 5,
        });
        expect(res.taxableAmount).toBe(100);
        expect(res.totalTax).toBe(5);
        expect(res.cgstAmount).toBe(2.5);
        expect(res.sgstAmount).toBe(2.5);
        expect(res.grandTotal).toBe(105);

        const oddPaise = calculateInclusiveGstBreakdown({
            totalAmount: 99,
            gstEnabled: true,
            gstin: '29ABCDE1234F1Z5',
            gstRate: 5,
        });
        expect(oddPaise.taxableAmount + oddPaise.cgstAmount + oddPaise.sgstAmount).toBeCloseTo(99, 2);
    });

    it('validates GSTIN format when enabling GST billing', () => {
        expect(validateGstConfig({ gstEnabled: true, gstin: 'INVALID', gstRate: 5 }).valid).toBe(false);
        expect(validateGstConfig({ gstEnabled: true, gstin: '29abcde1234f1z5', gstRate: 5 })).toEqual({
            valid: true,
            gstEnabled: true,
            gstin: '29ABCDE1234F1Z5',
            gstRate: 5,
        });
        expect(validateGstConfig({ gstEnabled: false, gstin: '', gstRate: 5 }).valid).toBe(true);
    });

    it('stores server-computed GST breakdown on created order', async () => {
        const req = new Request('http://localhost:3000/api/orders', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                cafeId: 'CAFE001',
                tableId: 'tbl-1',
                paymentMethod: 'counter',
                items: [{ itemId: 'item-1', quantity: 2 }],
            }),
        });
        const res = await placeOrder(req);
        expect(res.status).toBe(201);
        const body = await res.json();
        expect(body.totalAmount).toBe(210);
        expect(body.gstBreakdown).toBeTruthy();
        expect(body.gstBreakdown.taxableAmount).toBe(200);
        expect(body.gstBreakdown.cgstAmount).toBe(5);
        expect(body.gstBreakdown.sgstAmount).toBe(5);
        expect(body.gstBreakdown.gstin).toBe('29ABCDE1234F1Z5');
    });
});
