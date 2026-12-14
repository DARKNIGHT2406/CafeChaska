import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { signCafeToken } = await import('@/lib/serverAuth.js');
const { PATCH: updateOrderStatus } = await import('@/app/api/orders/[cafeId]/[orderId]/status/route.js');

function makeStatusReq(token, orderId, body) {
    return [
        new Request(`http://localhost:3000/api/orders/CAFE001/${orderId}/status`, {
            method: 'PATCH',
            headers: {
                origin: 'http://localhost:3000',
                cookie: `token=${token}`,
                'content-type': 'application/json',
            },
            body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ cafeId: 'CAFE001', orderId }) },
    ];
}

describe('Order status transitions and UPI payment verification', () => {
    let token;

    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
        const cafe = seedTestCafe(dbState, { slug: 'CAFE001' });
        token = signCafeToken(cafe);

        dbState.orders.push(
            {
                id: 'ord-counter',
                cafe_id: 'CAFE001',
                table_id: 'tbl-1',
                table_number: 'T1',
                items: [{ itemId: 'i1', name: 'Chai', price: 40, quantity: 1 }],
                total_amount: 40,
                payment_status: 'pending',
                payment_method: 'counter',
                status: 'pending',
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            },
            {
                id: 'ord-upi',
                cafe_id: 'CAFE001',
                table_id: 'tbl-1',
                table_number: 'T1',
                items: [{ itemId: 'i1', name: 'Chai', price: 40, quantity: 2 }],
                total_amount: 80,
                payment_status: 'claimed',
                payment_method: 'upi',
                payment_utr: '412345678901',
                status: 'pending',
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            }
        );
    });

    it('advances counter order through preparing -> ready -> completed and blocks reverse transition', async () => {
        let res = await updateOrderStatus(...makeStatusReq(token, 'ord-counter', { status: 'preparing' }));
        expect(res.status).toBe(200);
        expect((await res.json()).status).toBe('preparing');

        res = await updateOrderStatus(...makeStatusReq(token, 'ord-counter', { status: 'ready' }));
        expect(res.status).toBe(200);
        expect((await res.json()).status).toBe('ready');

        res = await updateOrderStatus(...makeStatusReq(token, 'ord-counter', { status: 'completed', paymentStatus: 'paid' }));
        expect(res.status).toBe(200);
        const done = await res.json();
        expect(done.status).toBe('completed');
        expect(done.paymentStatus).toBe('paid');

        // Completed orders cannot move back to pending
        const reverseRes = await updateOrderStatus(...makeStatusReq(token, 'ord-counter', { status: 'pending' }));
        expect(reverseRes.status).toBe(409);
    });

    it('allows marking a counter order as paid independently via Mark Paid', async () => {
        const res = await updateOrderStatus(...makeStatusReq(token, 'ord-counter', { paymentStatus: 'paid' }));
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.paymentStatus).toBe('paid');
        expect(body.status).toBe('pending');
    });

    it('blocks unpaid UPI order from entering preparing until payment is approved', async () => {
        const blockedRes = await updateOrderStatus(...makeStatusReq(token, 'ord-upi', { status: 'preparing' }));
        expect(blockedRes.status).toBe(400);

        const approveRes = await updateOrderStatus(...makeStatusReq(token, 'ord-upi', { action: 'approve_payment' }));
        expect(approveRes.status).toBe(200);
        const approvedBody = await approveRes.json();
        expect(approvedBody.paymentStatus).toBe('paid');
        expect(approvedBody.status).toBe('confirmed');

        // Double-approval must fail with 409
        const doubleApproveRes = await updateOrderStatus(...makeStatusReq(token, 'ord-upi', { action: 'approve_payment' }));
        expect(doubleApproveRes.status).toBe(409);

        // Now preparing is allowed
        const prepRes = await updateOrderStatus(...makeStatusReq(token, 'ord-upi', { status: 'preparing' }));
        expect(prepRes.status).toBe(200);
    });

    it('cancels order on reject_payment and prevents subsequent approval', async () => {
        const rejectRes = await updateOrderStatus(...makeStatusReq(token, 'ord-upi', { action: 'reject_payment' }));
        expect(rejectRes.status).toBe(200);
        const body = await rejectRes.json();
        expect(body.paymentStatus).toBe('rejected');
        expect(body.status).toBe('cancelled');

        const approveAfterReject = await updateOrderStatus(...makeStatusReq(token, 'ord-upi', { action: 'approve_payment' }));
        expect(approveAfterReject.status).toBe(409);
    });
});
