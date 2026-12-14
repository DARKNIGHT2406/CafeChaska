import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { signCafeToken } = await import('@/lib/serverAuth.js');
const { GET: listOrders } = await import('@/app/api/orders/[cafeId]/route.js');
const { PATCH: updateOrderStatus } = await import('@/app/api/orders/[cafeId]/[orderId]/status/route.js');
const { GET: listTables, POST: createTable, DELETE: deleteTable } = await import('@/app/api/tables/[id]/route.js');
const { POST: createMenuItem } = await import('@/app/api/menu-items/route.js');
const { PUT: updateMenuItem, DELETE: deleteMenuItem } = await import('@/app/api/menu-items/[id]/route.js');
const { PUT: updateCategory, DELETE: deleteCategory } = await import('@/app/api/categories/[id]/route.js');
const { GET: getCafeById, PATCH: patchCafeById } = await import('@/app/api/cafe/[cafeId]/route.js');

function authHeaders(token, extra = {}) {
    return {
        origin: 'http://localhost:3000',
        cookie: `token=${token}`,
        ...extra,
    };
}

describe('Multi-tenant cross-cafe access denial', () => {
    let cafe1Token;

    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);

        const c1 = seedTestCafe(dbState, { slug: 'CAFE001' });
        seedTestCafe(dbState, { slug: 'CAFE002' });
        cafe1Token = signCafeToken(c1);

        dbState.categories.push(
            { id: 'cat-1', name: 'Drinks', cafe_id: 'CAFE001' },
            { id: 'cat-2', name: 'Cafe2 Category', cafe_id: 'CAFE002' }
        );
        dbState.menuItems.push({
            id: 'item-c2',
            name: 'Cafe2 Latte',
            price: 120,
            category_id: 'cat-2',
            cafe_id: 'CAFE002',
            is_available: true,
        });
        dbState.tables.push({ id: 'tbl-c2', table_number: 'T9', cafe_id: 'CAFE002' });
        dbState.orders.push({
            id: 'ord-c2',
            cafe_id: 'CAFE002',
            table_id: 'tbl-c2',
            table_number: 'T9',
            items: [{ itemId: 'item-c2', name: 'Cafe2 Latte', price: 120, quantity: 1 }],
            total_amount: 120,
            payment_status: 'pending',
            payment_method: 'counter',
            status: 'pending',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
        });
    });

    it('rejects unauthenticated requests with 401', async () => {
        const res = await listOrders(new Request('http://localhost:3000/api/orders/CAFE001'), {
            params: Promise.resolve({ cafeId: 'CAFE001' }),
        });
        expect(res.status).toBe(401);
    });

    it('blocks CAFE001 admin from reading or updating CAFE002 orders', async () => {
        const listRes = await listOrders(
            new Request('http://localhost:3000/api/orders/CAFE002', { headers: authHeaders(cafe1Token) }),
            { params: Promise.resolve({ cafeId: 'CAFE002' }) }
        );
        expect(listRes.status).toBe(403);

        const patchRes = await updateOrderStatus(
            new Request('http://localhost:3000/api/orders/CAFE002/ord-c2/status', {
                method: 'PATCH',
                headers: authHeaders(cafe1Token, { 'content-type': 'application/json' }),
                body: JSON.stringify({ status: 'preparing' }),
            }),
            { params: Promise.resolve({ cafeId: 'CAFE002', orderId: 'ord-c2' }) }
        );
        expect(patchRes.status).toBe(403);
        expect(dbState.orders[0].status).toBe('pending');
    });

    it('blocks CAFE001 admin from listing, creating, or deleting CAFE002 tables', async () => {
        const getRes = await listTables(
            new Request('http://localhost:3000/api/tables/CAFE002', { headers: authHeaders(cafe1Token) }),
            { params: Promise.resolve({ id: 'CAFE002' }) }
        );
        expect(getRes.status).toBe(403);

        const postRes = await createTable(
            new Request('http://localhost:3000/api/tables/CAFE002', {
                method: 'POST',
                headers: authHeaders(cafe1Token, { 'content-type': 'application/json' }),
                body: JSON.stringify({ tableNumber: '99' }),
            }),
            { params: Promise.resolve({ id: 'CAFE002' }) }
        );
        expect(postRes.status).toBe(403);

        const delRes = await deleteTable(
            new Request('http://localhost:3000/api/tables/tbl-c2', {
                method: 'DELETE',
                headers: authHeaders(cafe1Token),
            }),
            { params: Promise.resolve({ id: 'tbl-c2' }) }
        );
        expect(delRes.status).toBe(404);
        expect(dbState.tables).toHaveLength(1);
    });

    it('blocks CAFE001 admin from creating items under CAFE002 category or modifying/deleting CAFE002 menu/categories/profile', async () => {
        const createItemRes = await createMenuItem(
            new Request('http://localhost:3000/api/menu-items', {
                method: 'POST',
                headers: authHeaders(cafe1Token, { 'content-type': 'application/json' }),
                body: JSON.stringify({ name: 'Intruder', price: 10, categoryId: 'cat-2', cafeId: 'CAFE002' }),
            })
        );
        expect(createItemRes.status).toBe(400);

        const putItemRes = await updateMenuItem(
            new Request('http://localhost:3000/api/menu-items/item-c2', {
                method: 'PUT',
                headers: authHeaders(cafe1Token, { 'content-type': 'application/json' }),
                body: JSON.stringify({ price: 1 }),
            }),
            { params: Promise.resolve({ id: 'item-c2' }) }
        );
        expect(putItemRes.status).toBe(404);

        const delItemRes = await deleteMenuItem(
            new Request('http://localhost:3000/api/menu-items/item-c2', {
                method: 'DELETE',
                headers: authHeaders(cafe1Token),
            }),
            { params: Promise.resolve({ id: 'item-c2' }) }
        );
        expect(delItemRes.status).toBe(404);

        const putCatRes = await updateCategory(
            new Request('http://localhost:3000/api/categories/cat-2', {
                method: 'PUT',
                headers: authHeaders(cafe1Token, { 'content-type': 'application/json' }),
                body: JSON.stringify({ name: 'Hijacked' }),
            }),
            { params: Promise.resolve({ id: 'cat-2' }) }
        );
        expect(putCatRes.status).toBe(404);

        const delCatRes = await deleteCategory(
            new Request('http://localhost:3000/api/categories/cat-2', {
                method: 'DELETE',
                headers: authHeaders(cafe1Token),
            }),
            { params: Promise.resolve({ id: 'cat-2' }) }
        );
        expect(delCatRes.status).toBe(404);

        const getCafeRes = await getCafeById(
            new Request('http://localhost:3000/api/cafe/CAFE002', { headers: authHeaders(cafe1Token) }),
            { params: Promise.resolve({ cafeId: 'CAFE002' }) }
        );
        expect(getCafeRes.status).toBe(403);

        const patchCafeRes = await patchCafeById(
            new Request('http://localhost:3000/api/cafe/CAFE002', {
                method: 'PATCH',
                headers: authHeaders(cafe1Token, { 'content-type': 'application/json' }),
                body: JSON.stringify({ name: 'Hijacked Cafe' }),
            }),
            { params: Promise.resolve({ cafeId: 'CAFE002' }) }
        );
        expect(patchCafeRes.status).toBe(403);
    });
});
