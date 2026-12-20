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
const { POST: changeUserPassword } = await import('@/app/api/auth/change-password/route.js');
const { GET: listTeam, POST: createTeamMember } = await import('@/app/api/cafe/team/route.js');
const { PATCH: updateTeamMember } = await import('@/app/api/cafe/team/[userId]/route.js');
const { GET: getSettings, PATCH: patchSettings } = await import('@/app/api/cafe/settings/route.js');
const { PATCH: patchUpi } = await import('@/app/api/cafe/upi/route.js');
const { PATCH: patchOwnerPassword } = await import('@/app/api/cafe/password/route.js');
const { GET: getDashboard } = await import('@/app/api/dashboard/[cafeId]/route.js');
const { GET: listOrders } = await import('@/app/api/orders/[cafeId]/route.js');
const { PATCH: updateOrderStatus } = await import('@/app/api/orders/[cafeId]/[orderId]/status/route.js');
const { POST: createCategory } = await import('@/app/api/categories/route.js');
const { PUT: updateCategory, DELETE: deleteCategory } = await import('@/app/api/categories/[id]/route.js');
const { POST: createMenuItem } = await import('@/app/api/menu-items/route.js');
const { PUT: updateMenuItem, DELETE: deleteMenuItem } = await import('@/app/api/menu-items/[id]/route.js');
const { GET: listTables, POST: createTable, DELETE: deleteTable } = await import('@/app/api/tables/[id]/route.js');

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const sql001 = fs.readFileSync(path.join(migrationsDir, '001_schema_and_indexes.sql'), 'utf8');
const sql003 = fs.readFileSync(path.join(migrationsDir, '003_cafe_users_and_roles.sql'), 'utf8');

function extractCookieToken(res) {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/token=([^;]+)/);
    return match ? match[1] : '';
}

function makeAuthReq(url, { method = 'GET', token, body } = {}) {
    const headers = new Headers({
        origin: 'http://localhost:3000',
        'x-forwarded-for': '198.51.100.77',
    });
    if (token) headers.set('cookie', `token=${token}`);
    if (body !== undefined) headers.set('content-type', 'application/json');
    return new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

describe('Phase 1: Multi-user accounts, RBAC permissions, deactivation & migration 003 (PGlite)', () => {
    let pg;
    let ownerToken;
    let managerToken;
    let staffToken;
    let managerUser;
    let staffUser;

    beforeAll(async () => {
        const instance = await createInMemoryPostgres();
        pg = instance.pg;
        activeSql = instance.sql;

        for (const stmt of splitSqlStatements(sql001)) await activeSql.query(stmt);

        const hash1 = bcrypt.hashSync('OwnerStrongPassword123!', 4);
        const hash2 = bcrypt.hashSync('OwnerTwoPassword123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version)
            VALUES ('cafe-1', 'CAFE001', 'Cafe One', ${hash1}, 1),
                   ('cafe-2', 'CAFE002', 'Cafe Two', ${hash2}, 1)
        `;

        // Apply 003 twice to verify idempotency and owner backfill
        for (const stmt of splitSqlStatements(sql003)) await activeSql.query(stmt);
        for (const stmt of splitSqlStatements(sql003)) await activeSql.query(stmt);

        await activeSql`
            INSERT INTO categories (id, name, cafe_id)
            VALUES ('cat-1', 'Coffee', 'CAFE001'), ('cat-empty', 'TempCat', 'CAFE001')
        `;
        await activeSql`
            INSERT INTO menu_items (id, name, price, category_id, cafe_id, is_available)
            VALUES ('item-1', 'Espresso', 100, 'cat-1', 'CAFE001', true)
        `;
        await activeSql`
            INSERT INTO cafe_tables (id, table_number, cafe_id, qr_code_data)
            VALUES ('tbl-1', 'T1', 'CAFE001', '')
        `;
        await activeSql`
            INSERT INTO orders (
                id, cafe_id, table_id, table_number, items, total_amount,
                payment_method, payment_status, payment_utr, status
            )
            VALUES (
                'ord-1', 'CAFE001', 'tbl-1', 'T1',
                ${JSON.stringify([{ itemId: 'item-1', name: 'Espresso', price: 100, quantity: 1 }])}::jsonb,
                100, 'upi', 'claimed', '123456789012', 'pending'
            )
        `;

        const ownerLogin = await loginRoute(makeAuthReq('http://localhost:3000/api/auth/login', {
            method: 'POST',
            body: { cafeId: 'CAFE001', password: 'OwnerStrongPassword123!' },
        }));
        expect(ownerLogin.status).toBe(200);
        ownerToken = extractCookieToken(ownerLogin);

        const createMgrRes = await createTeamMember(makeAuthReq('http://localhost:3000/api/cafe/team', {
            method: 'POST',
            token: ownerToken,
            body: {
                cafeId: 'CAFE001',
                name: 'Maya Manager',
                username: 'maya',
                role: 'manager',
                temporaryPassword: 'TempManagerPass99!',
            },
        }));
        expect(createMgrRes.status).toBe(201);
        const createMgrJson = await createMgrRes.json();
        expect(createMgrJson.temporaryPassword).toBe('TempManagerPass99!');
        managerUser = createMgrJson.user;

        // Duplicate username is rejected cleanly with 409
        const dupUserRes = await createTeamMember(makeAuthReq('http://localhost:3000/api/cafe/team', {
            method: 'POST',
            token: ownerToken,
            body: {
                cafeId: 'CAFE001',
                name: 'Maya Duplicate',
                username: 'maya',
                role: 'staff',
                temporaryPassword: 'TempManagerPass99!',
            },
        }));
        expect(dupUserRes.status).toBe(409);

        // Cross-cafe payload in body is rejected with 403
        const crossBodyRes = await createTeamMember(makeAuthReq('http://localhost:3000/api/cafe/team', {
            method: 'POST',
            token: ownerToken,
            body: {
                cafeId: 'CAFE002',
                name: 'Cross Cafe User',
                username: 'hacker1',
                role: 'staff',
                temporaryPassword: 'TempHackerPass99!',
            },
        }));
        expect(crossBodyRes.status).toBe(403);

        const createStaffRes = await createTeamMember(makeAuthReq('http://localhost:3000/api/cafe/team', {
            method: 'POST',
            token: ownerToken,
            body: {
                cafeId: 'CAFE001',
                name: 'Sam Staff',
                username: 'sam',
                role: 'staff',
                temporaryPassword: 'TempStaffPass99!',
            },
        }));
        expect(createStaffRes.status).toBe(201);
        staffUser = (await createStaffRes.json()).user;

        const staffTempLogin = await loginRoute(makeAuthReq('http://localhost:3000/api/auth/login', {
            method: 'POST',
            body: { cafeId: 'CAFE001', username: 'sam', password: 'TempStaffPass99!' },
        }));
        expect(staffTempLogin.status).toBe(200);
        expect((await staffTempLogin.json()).user.mustChangePassword).toBe(true);
        const tempToken = extractCookieToken(staffTempLogin);

        // Forced must_change_password blocks other API endpoints until changed
        const blockedBeforePwChange = await listOrders(
            makeAuthReq('http://localhost:3000/api/orders/CAFE001', { token: tempToken }),
            { params: Promise.resolve({ cafeId: 'CAFE001' }) }
        );
        expect(blockedBeforePwChange.status).toBe(403);

        const pwChangeRes = await changeUserPassword(makeAuthReq('http://localhost:3000/api/auth/change-password', {
            method: 'POST',
            token: tempToken,
            body: { currentPassword: 'TempStaffPass99!', newPassword: 'StaffFinalPass123!' },
        }));
        expect(pwChangeRes.status).toBe(200);
        staffToken = extractCookieToken(pwChangeRes);

        const oldTempAfterChange = await listOrders(
            makeAuthReq('http://localhost:3000/api/orders/CAFE001', { token: tempToken }),
            { params: Promise.resolve({ cafeId: 'CAFE001' }) }
        );
        expect(oldTempAfterChange.status).toBe(401);

        const mgrLogin = await loginRoute(makeAuthReq('http://localhost:3000/api/auth/login', {
            method: 'POST',
            body: { cafeId: 'CAFE001', username: 'maya', password: 'TempManagerPass99!' },
        }));
        const mgrChange = await changeUserPassword(makeAuthReq('http://localhost:3000/api/auth/change-password', {
            method: 'POST',
            token: extractCookieToken(mgrLogin),
            body: { currentPassword: 'TempManagerPass99!', newPassword: 'ManagerFinalPass123!' },
        }));
        expect(mgrChange.status).toBe(200);
        managerToken = extractCookieToken(mgrChange);
    }, 30000);

    afterAll(async () => {
        if (pg) await pg.close();
    });

    it('enforces the exact permission matrix across owner, manager, and staff on all API routes', async () => {
        for (const [roleToken, expected] of [[ownerToken, 200], [managerToken, 403], [staffToken, 403]]) {
            const teamRes = await listTeam(makeAuthReq('http://localhost:3000/api/cafe/team', { token: roleToken }));
            expect(teamRes.status).toBe(expected);

            const settingsGet = await getSettings(makeAuthReq('http://localhost:3000/api/cafe/settings', { token: roleToken }));
            expect(settingsGet.status).toBe(expected);
        }

        expect((await patchSettings(makeAuthReq('http://localhost:3000/api/cafe/settings', {
            method: 'PATCH', token: managerToken, body: { name: 'Hacked' },
        }))).status).toBe(403);
        expect((await patchUpi(makeAuthReq('http://localhost:3000/api/cafe/upi', {
            method: 'PATCH', token: managerToken, body: { upiId: 'x@ybl', currentPassword: 'ManagerFinalPass123!' },
        }))).status).toBe(403);
        expect((await patchOwnerPassword(makeAuthReq('http://localhost:3000/api/cafe/password', {
            method: 'PATCH', token: managerToken, body: { currentPassword: 'x', newPassword: 'LongPassword123!' },
        }))).status).toBe(403);

        for (const [roleToken, expected] of [[ownerToken, 200], [managerToken, 200], [staffToken, 403]]) {
            const dashRes = await getDashboard(
                makeAuthReq('http://localhost:3000/api/dashboard/CAFE001', { token: roleToken }),
                { params: Promise.resolve({ cafeId: 'CAFE001' }) }
            );
            expect(dashRes.status).toBe(expected);

            const tblListRes = await listTables(
                makeAuthReq('http://localhost:3000/api/tables/CAFE001', { token: roleToken }),
                { params: Promise.resolve({ id: 'CAFE001' }) }
            );
            expect(tblListRes.status).toBe(expected);
        }

        expect((await createMenuItem(makeAuthReq('http://localhost:3000/api/menu-items', {
            method: 'POST', token: staffToken, body: { name: 'Latte', price: 150, categoryId: 'cat-1' },
        }))).status).toBe(403);
        expect((await createCategory(makeAuthReq('http://localhost:3000/api/categories', {
            method: 'POST', token: staffToken, body: { name: 'Tea' },
        }))).status).toBe(403);
        expect((await updateCategory(makeAuthReq('http://localhost:3000/api/categories/cat-1', {
            method: 'PUT', token: staffToken, body: { name: 'Hacked' },
        }), { params: Promise.resolve({ id: 'cat-1' }) })).status).toBe(403);
        expect((await deleteCategory(makeAuthReq('http://localhost:3000/api/categories/cat-empty', {
            method: 'DELETE', token: staffToken,
        }), { params: Promise.resolve({ id: 'cat-empty' }) })).status).toBe(403);
        expect((await deleteMenuItem(makeAuthReq('http://localhost:3000/api/menu-items/item-1', {
            method: 'DELETE', token: staffToken,
        }), { params: Promise.resolve({ id: 'item-1' }) })).status).toBe(403);
        expect((await createTable(makeAuthReq('http://localhost:3000/api/tables/CAFE001', {
            method: 'POST', token: staffToken, body: { tableNumber: 'T9' },
        }), { params: Promise.resolve({ id: 'CAFE001' }) })).status).toBe(403);
        expect((await deleteTable(makeAuthReq('http://localhost:3000/api/tables/tbl-1', {
            method: 'DELETE', token: staffToken,
        }), { params: Promise.resolve({ id: 'tbl-1' }) })).status).toBe(403);

        // Manager can create categories
        expect((await createCategory(makeAuthReq('http://localhost:3000/api/categories', {
            method: 'POST', token: managerToken, body: { name: 'Bakery' },
        }))).status).toBe(201);

        // Staff can ONLY toggle sold-out (`isAvailable`)
        const staffPriceAttempt = await updateMenuItem(
            makeAuthReq('http://localhost:3000/api/menu-items/item-1', {
                method: 'PUT', token: staffToken, body: { price: 1, isAvailable: false },
            }),
            { params: Promise.resolve({ id: 'item-1' }) }
        );
        expect(staffPriceAttempt.status).toBe(403);

        const staffSoldOutRes = await updateMenuItem(
            makeAuthReq('http://localhost:3000/api/menu-items/item-1', {
                method: 'PUT', token: staffToken, body: { isAvailable: false },
            }),
            { params: Promise.resolve({ id: 'item-1' }) }
        );
        expect(staffSoldOutRes.status).toBe(200);
        expect((await staffSoldOutRes.json()).isAvailable).toBe(false);

        // Staff can approve payment and verifiedBy + audit log record user's name + id
        const approveRes = await updateOrderStatus(
            makeAuthReq('http://localhost:3000/api/orders/CAFE001/ord-1/status', {
                method: 'PATCH', token: staffToken, body: { action: 'approve_payment' },
            }),
            { params: Promise.resolve({ cafeId: 'CAFE001', orderId: 'ord-1' }) }
        );
        expect(approveRes.status).toBe(200);
        const approvedOrder = await approveRes.json();
        expect(approvedOrder.paymentVerifiedBy).toContain('Sam Staff');
        expect(approvedOrder.paymentVerifiedBy).toContain(staffUser.id);

        const auditRows = await activeSql`
            SELECT actor_user_id, actor_name FROM payment_audit_logs
            WHERE cafe_slug = 'CAFE001' AND order_id = 'ord-1' AND action = 'payment_approved'
        `;
        expect(auditRows[0].actor_user_id).toBe(staffUser.id);
        expect(auditRows[0].actor_name).toBe('Sam Staff');
    });

    it('blocks cross-cafe access and immediately invalidates deactivated or password-reset users', async () => {
        const crossCafeRes = await getDashboard(
            makeAuthReq('http://localhost:3000/api/dashboard/CAFE002', { token: managerToken }),
            { params: Promise.resolve({ cafeId: 'CAFE002' }) }
        );
        expect(crossCafeRes.status).toBe(403);

        const deactivateRes = await updateTeamMember(
            makeAuthReq(`http://localhost:3000/api/cafe/team/${managerUser.id}`, {
                method: 'PATCH', token: ownerToken, body: { isActive: false },
            }),
            { params: Promise.resolve({ userId: managerUser.id }) }
        );
        expect(deactivateRes.status).toBe(200);

        const afterDeactivate = await listOrders(
            makeAuthReq('http://localhost:3000/api/orders/CAFE001', { token: managerToken }),
            { params: Promise.resolve({ cafeId: 'CAFE001' }) }
        );
        expect(afterDeactivate.status).toBe(401);

        const inactiveLogin = await loginRoute(makeAuthReq('http://localhost:3000/api/auth/login', {
            method: 'POST',
            body: { cafeId: 'CAFE001', username: 'maya', password: 'ManagerFinalPass123!' },
        }));
        expect(inactiveLogin.status).toBe(401);

        const resetRes = await updateTeamMember(
            makeAuthReq(`http://localhost:3000/api/cafe/team/${staffUser.id}`, {
                method: 'PATCH', token: ownerToken, body: { resetPassword: true },
            }),
            { params: Promise.resolve({ userId: staffUser.id }) }
        );
        expect(resetRes.status).toBe(200);
        expect((await resetRes.json()).temporaryPassword).toBeTruthy();

        const oldStaffAfterReset = await listOrders(
            makeAuthReq('http://localhost:3000/api/orders/CAFE001', { token: staffToken }),
            { params: Promise.resolve({ cafeId: 'CAFE001' }) }
        );
        expect(oldStaffAfterReset.status).toBe(401);

        const ownerBackfill = await activeSql`
            SELECT id, username, role FROM cafe_users WHERE cafe_id = 'CAFE002' AND username = 'owner'
        `;
        expect(ownerBackfill).toHaveLength(1);
        expect(ownerBackfill[0].role).toBe('owner');
    });

    it('auto-backfills a legacy cafe owner missing from cafe_users so they can add staff and staff can log in', async () => {
        const legacyHash = bcrypt.hashSync('LegacyCafeThreePass123!', 4);
        await activeSql`
            INSERT INTO cafes (id, slug, name, password, token_version)
            VALUES ('cafe-3', 'CAFE003', 'Legacy Three', ${legacyHash}, 1)
        `;

        const legacyLogin = await loginRoute(makeAuthReq('http://localhost:3000/api/auth/login', {
            method: 'POST',
            body: { cafeId: 'CAFE003', password: 'LegacyCafeThreePass123!' },
        }));
        expect(legacyLogin.status).toBe(200);
        const legacyToken = extractCookieToken(legacyLogin);

        const addStaffRes = await createTeamMember(makeAuthReq('http://localhost:3000/api/cafe/team', {
            method: 'POST',
            token: legacyToken,
            body: {
                cafeId: 'CAFE003',
                name: 'Rohan Counter',
                username: 'rohan',
                role: 'staff',
                temporaryPassword: 'RohanTempPassword123!',
            },
        }));
        expect(addStaffRes.status).toBe(201);
        const addJson = await addStaffRes.json();
        expect(addJson.temporaryPassword).toBe('RohanTempPassword123!');

        // GET /api/cafe/team returns backfilled owner + rohan without leaking temporaryPassword
        const listAfterRes = await listTeam(makeAuthReq('http://localhost:3000/api/cafe/team', {
            method: 'GET',
            token: legacyToken,
        }));
        expect(listAfterRes.status).toBe(200);
        const listJson = await listAfterRes.json();
        expect(listJson.users.map((u) => u.username)).toEqual(['owner', 'rohan']);
        expect(JSON.stringify(listJson)).not.toContain('RohanTempPassword123!');

        // Newly added staff logs in and is prompted to change password
        const rohanLogin = await loginRoute(makeAuthReq('http://localhost:3000/api/auth/login', {
            method: 'POST',
            body: { cafeId: 'CAFE003', username: 'rohan', password: 'RohanTempPassword123!' },
        }));
        expect(rohanLogin.status).toBe(200);
        const rohanData = await rohanLogin.json();
        expect(rohanData.user.role).toBe('staff');
        expect(rohanData.user.mustChangePassword).toBe(true);
    });
});
