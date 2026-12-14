import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDbState, createMockSql, seedTestCafe, buildRealDbModuleExports } from './helpers/mockDb.js';

let dbState;
let mockSql;

vi.mock('@/lib/db', () => buildRealDbModuleExports(() => mockSql));

const { signCafeToken } = await import('@/lib/serverAuth.js');
const { POST: createMenuItem } = await import('@/app/api/menu-items/route.js');
const { PUT: updateMenuItem } = await import('@/app/api/menu-items/[id]/route.js');
const { POST: createOrder } = await import('@/app/api/orders/route.js');

describe('2.4 Sold out toggle & checkout availability enforcement', () => {
    let token;

    beforeEach(() => {
        dbState = createMockDbState();
        mockSql = createMockSql(dbState);
        const cafe = seedTestCafe(dbState, { slug: 'CAFE001' });
        token = signCafeToken(cafe);
        dbState.categories.push({ id: 'cat-1', name: 'Drinks', cafe_id: 'CAFE001' });
        dbState.tables.push({ id: 'tbl-1', table_number: 'T1', cafe_id: 'CAFE001' });
    });

    it('accepts boolean-only isAvailable on menu item create & update and rejects non-booleans', async () => {
        const badCreate = await createMenuItem(
            new Request('http://localhost:3000/api/menu-items', {
                method: 'POST',
                headers: { origin: 'http://localhost:3000', cookie: `token=${token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ name: 'Latte', price: 140, categoryId: 'cat-1', isAvailable: 'false' }),
            })
        );
        expect(badCreate.status).toBe(400);

        const okCreate = await createMenuItem(
            new Request('http://localhost:3000/api/menu-items', {
                method: 'POST',
                headers: { origin: 'http://localhost:3000', cookie: `token=${token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ name: 'Latte', price: 140, categoryId: 'cat-1', isAvailable: false }),
            })
        );
        expect(okCreate.status).toBe(201);
        const created = await okCreate.json();
        expect(created.isAvailable).toBe(false);

        const badPut = await updateMenuItem(
            new Request(`http://localhost:3000/api/menu-items/${created.id}`, {
                method: 'PUT',
                headers: { origin: 'http://localhost:3000', cookie: `token=${token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ isAvailable: 1 }),
            }),
            { params: Promise.resolve({ id: created.id }) }
        );
        expect(badPut.status).toBe(400);

        const okPut = await updateMenuItem(
            new Request(`http://localhost:3000/api/menu-items/${created.id}`, {
                method: 'PUT',
                headers: { origin: 'http://localhost:3000', cookie: `token=${token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ isAvailable: true }),
            }),
            { params: Promise.resolve({ id: created.id }) }
        );
        expect(okPut.status).toBe(200);
        expect((await okPut.json()).isAvailable).toBe(true);
    });

    it('rejects sold-out items on checkout and names them in the error', async () => {
        dbState.menuItems.push(
            { id: 'item-avail', name: 'Masala Chai', price: 40, category_id: 'cat-1', cafe_id: 'CAFE001', is_available: true },
            { id: 'item-out', name: 'Truffle Brownie', price: 190, category_id: 'cat-1', cafe_id: 'CAFE001', is_available: false }
        );

        const res = await createOrder(
            new Request('http://localhost:3000/api/orders', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.88' },
                body: JSON.stringify({
                    cafeId: 'CAFE001',
                    tableId: 'tbl-1',
                    items: [
                        { itemId: 'item-avail', quantity: 1 },
                        { itemId: 'item-out', quantity: 2 },
                    ],
                }),
            })
        );
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.message).toContain('Truffle Brownie');
        expect(body.unavailableItemIds).toEqual(['item-out']);
        expect(dbState.orders).toHaveLength(0);
    });

    it('allows toggling isAvailable on legacy menu items whose existing media uses old /uploads or http paths', async () => {
        dbState.menuItems.push({
            id: 'item-legacy-img',
            name: 'Legacy Sandwich',
            price: 90,
            image_url: '/uploads/legacy-sandwich.jpg',
            images: ['/uploads/legacy-sandwich.jpg'],
            video_url: 'http://cdn.legacy.example/vid.mp4',
            category_id: 'cat-1',
            cafe_id: 'CAFE001',
            is_available: true,
        });

        const toggleRes = await updateMenuItem(
            new Request('http://localhost:3000/api/menu-items/item-legacy-img', {
                method: 'PUT',
                headers: { origin: 'http://localhost:3000', cookie: `token=${token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ isAvailable: false }),
            }),
            { params: Promise.resolve({ id: 'item-legacy-img' }) }
        );
        expect(toggleRes.status).toBe(200);
        expect((await toggleRes.json()).isAvailable).toBe(false);
    });
});
