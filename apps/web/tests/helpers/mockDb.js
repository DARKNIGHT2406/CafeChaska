import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

function buildSqlText(strings, values) {
    let text = '';
    for (let i = 0; i < strings.length; i++) {
        text += strings[i];
        if (i < values.length) {
            text += `$${i + 1}`;
        }
    }
    return text.replace(/\s+/g, ' ').trim();
}

function parsePgIntervalMs(spec) {
    const str = String(spec || '');
    const secMatch = str.match(/(\d+)\s*\*\s*INTERVAL\s+'1 second'/i);
    if (secMatch) return Number(secMatch[1]) * 1000;
    return null;
}

export function createMockDbState() {
    return {
        nowMs: Date.now(),
        failNextQuery: false,
        cafes: [],
        categories: [],
        menuItems: [],
        tables: [],
        orders: [],
        rateLimits: new Map(),
        cafeUsers: [],
        auditLogs: {
            payment: [],
            upi: [],
            password: [],
            cafe: [],
        },
    };
}

export function seedTestCafe(state, { slug = 'CAFE001', name = 'Cafe One', password = 'CorrectPass123!', upiId = 'cafe1@okaxis', upiPayeeName = 'Cafe One', tokenVersion = 1 } = {}) {
    const id = `cafe-${slug}`;
    const hash = bcrypt.hashSync(password, 4);
    const cafe = {
        id,
        slug,
        name,
        password: hash,
        theme: 'japandi',
        logo_url: null,
        upi_id: upiId,
        upi_payee_name: upiPayeeName,
        token_version: tokenVersion,
        order_code_enabled: false,
        gst_enabled: false,
        gstin: '',
        gst_rate: 5,
        created_at: new Date(state.nowMs).toISOString(),
    };
    state.cafes.push(cafe);
    state.cafeUsers.push({
        id: `owner-${slug}`,
        cafe_id: slug,
        name,
        username: 'owner',
        email: null,
        password_hash: hash,
        role: 'owner',
        is_active: true,
        must_change_password: false,
        token_version: tokenVersion,
        created_at: cafe.created_at,
        last_login_at: null,
    });
    return cafe;
}

export function createMockSql(state) {
    async function sql(strings, ...values) {
        if (state.failNextQuery) {
            state.failNextQuery = false;
            throw new Error('Simulated database failure');
        }

        const q = buildSqlText(strings, values);
        const nowIso = new Date(state.nowMs).toISOString();

        // Rate limits cleanup
        if (q.startsWith('DELETE FROM rate_limits WHERE reset_at <= NOW()')) {
            for (const [k, v] of state.rateLimits.entries()) {
                if (new Date(v.reset_at).getTime() <= state.nowMs) {
                    state.rateLimits.delete(k);
                }
            }
            return [];
        }

        // Delete rate limit key
        if (q.startsWith('DELETE FROM rate_limits WHERE key =')) {
            state.rateLimits.delete(values[0]);
            return [];
        }

        // Select rate limit
        if (q.includes('FROM rate_limits WHERE key =')) {
            const entry = state.rateLimits.get(values[0]);
            if (!entry || new Date(entry.reset_at).getTime() <= state.nowMs) return [];
            const retryAfter = Math.max(1, Math.ceil((new Date(entry.reset_at).getTime() - state.nowMs) / 1000));
            return [{ count: entry.count, retry_after_sec: retryAfter }];
        }

        // Upsert rate limit (enforcePersistentRateLimit / incrementPersistentRateLimit)
        if (q.startsWith('INSERT INTO rate_limits')) {
            const key = values[0];
            const windowSec = Number(values[1]) || 60;
            const existing = state.rateLimits.get(key);
            const resetMs = existing ? new Date(existing.reset_at).getTime() : 0;
            let count;
            let nextResetMs;
            if (!existing || resetMs <= state.nowMs) {
                count = 1;
                nextResetMs = state.nowMs + windowSec * 1000;
            } else {
                count = existing.count + 1;
                nextResetMs = resetMs;
            }
            state.rateLimits.set(key, { key, count, reset_at: new Date(nextResetMs).toISOString() });
            const retryAfter = Math.max(1, Math.ceil((nextResetMs - state.nowMs) / 1000));
            return [{ count, retry_after_sec: retryAfter }];
        }

        // Cafe users queries (Phase 1)
        if (q.includes('FROM cafe_users u JOIN cafes c ON c.slug = u.cafe_id WHERE u.cafe_id =')) {
            const [cafeId, username] = values;
            const u = state.cafeUsers.find((r) => r.cafe_id === cafeId && r.username === username);
            if (!u) return [];
            const c = state.cafes.find((row) => row.slug === u.cafe_id);
            if (!c) return [];
            return [{
                ...u,
                cafe_row_id: c.id,
                cafe_slug: c.slug,
                cafe_name: c.name,
                logo_url: c.logo_url,
                theme: c.theme,
            }];
        }

        if (q.includes('FROM cafe_users u JOIN cafes c ON c.slug = u.cafe_id WHERE u.id =')) {
            const [userId, cafeId] = values;
            const u = state.cafeUsers.find((r) => r.id === userId && r.cafe_id === cafeId && r.is_active !== false);
            if (!u) return [];
            const c = state.cafes.find((row) => row.slug === u.cafe_id);
            if (!c) return [];
            return [{ ...u, cafe_row_id: c.id, cafe_name: c.name }];
        }

        if (q.startsWith('SELECT ') && q.includes('FROM cafe_users WHERE id =') && q.includes('AND cafe_id =')) {
            const [userId, cafeId] = values;
            const u = state.cafeUsers.find((r) => r.id === userId && r.cafe_id === cafeId);
            return u ? [{ ...u }] : [];
        }

        if (q.startsWith('SELECT ') && q.includes('FROM cafe_users WHERE cafe_id =') && q.includes('AND username =')) {
            const [cafeId, username] = values;
            const u = state.cafeUsers.find((r) => r.cafe_id === cafeId && r.username === username);
            return u ? [{ ...u }] : [];
        }

        if (q.startsWith('SELECT ') && q.includes('FROM cafe_users WHERE cafe_id =')) {
            const [cafeId] = values;
            return state.cafeUsers.filter((r) => r.cafe_id === cafeId).map((r) => ({ ...r }));
        }

        if (q.startsWith('INSERT INTO cafe_users')) {
            const [id, cafeId, name, username] = values;
            const hasLiteralNullEmail = q.includes('$4, NULL,');
            const email = hasLiteralNullEmail ? null : values[4];
            const hash = hasLiteralNullEmail ? values[4] : values[5];
            const role = q.includes("'owner'")
                ? 'owner'
                : (hasLiteralNullEmail ? values[5] : values[6]);
            const mustChange = q.includes("'owner', true, false, 1") ? false : true;
            if (state.cafeUsers.some((r) => r.cafe_id === cafeId && r.username === username)) {
                if (q.includes('ON CONFLICT (cafe_id, username) DO NOTHING')) return [];
                const err = new Error('duplicate key');
                err.code = '23505';
                throw err;
            }
            const row = {
                id,
                cafe_id: cafeId,
                name,
                username,
                email,
                password_hash: hash,
                role,
                is_active: true,
                must_change_password: mustChange,
                token_version: 1,
                created_at: nowIso,
                last_login_at: null,
            };
            state.cafeUsers.push(row);
            return [{ ...row }];
        }

        if (q.startsWith('UPDATE cafe_users SET last_login_at = NOW()')) {
            const [userId, cafeId] = values;
            const u = state.cafeUsers.find((r) => r.id === userId && r.cafe_id === cafeId);
            if (u) u.last_login_at = nowIso;
            return [];
        }

        if (q.startsWith('UPDATE cafe_users SET password_hash =') && q.includes("WHERE cafe_id =") && q.includes("role = 'owner'")) {
            const [hash, nextVer, cafeId] = values;
            const u = state.cafeUsers.find((r) => r.cafe_id === cafeId && r.role === 'owner');
            if (u) {
                u.password_hash = hash;
                u.must_change_password = false;
                u.token_version = Number(nextVer);
            }
            return [];
        }

        if (q.startsWith('UPDATE cafe_users SET password_hash =') && q.includes('WHERE id =')) {
            const hasExplicitVersion = q.includes('token_version = $');
            const [hash, nextVerOrUserId, userIdOrCafeId, cafeIdOrOldHash, maybeOldHash] = values;
            const nextVer = hasExplicitVersion ? Number(nextVerOrUserId) : null;
            const userId = hasExplicitVersion ? userIdOrCafeId : nextVerOrUserId;
            const cafeId = hasExplicitVersion ? cafeIdOrOldHash : userIdOrCafeId;
            const oldHash = hasExplicitVersion ? maybeOldHash : cafeIdOrOldHash;
            const u = state.cafeUsers.find((r) => r.id === userId && r.cafe_id === cafeId && r.password_hash === oldHash);
            if (!u) return [];
            u.password_hash = hash;
            u.must_change_password = false;
            u.token_version = nextVer ?? (u.token_version ?? 1) + 1;
            return [{ ...u }];
        }

        if (q.startsWith('UPDATE cafe_users SET role = COALESCE(')) {
            const [role, isActive, nextHash, resetPw, userId, cafeId] = values;
            const u = state.cafeUsers.find((r) => r.id === userId && r.cafe_id === cafeId && r.role !== 'owner');
            if (!u) return [];
            if (role !== null && role !== undefined) u.role = role;
            if (isActive !== null && isActive !== undefined) u.is_active = Boolean(isActive);
            if (nextHash !== null && nextHash !== undefined) u.password_hash = nextHash;
            if (resetPw) u.must_change_password = true;
            u.token_version = (u.token_version ?? 1) + 1;
            return [{ ...u }];
        }

        // Token version lookup (requireCafeAdmin)
        if (q.startsWith('SELECT COALESCE(token_version, 1) AS token_version FROM cafes WHERE slug =')) {
            const cafe = state.cafes.find((c) => c.slug === values[0]);
            return cafe ? [{ token_version: cafe.token_version ?? 1 }] : [];
        }

        // Schema capability probe
        if (q.includes("to_regclass('public.cafe_users')")) {
            return [{ has_cafe_users: true, has_subscriptions: true, has_audit_logs: true }];
        }

        // Plans & Subscriptions (Phase 3 / Register)
        if (q.startsWith('SELECT code FROM plans')) {
            return [{ code: 'starter' }];
        }
        if (q.startsWith('INSERT INTO subscriptions')) {
            return [{ id: values[0] }];
        }

        // Cafes select
        if (q.includes('FROM cafes WHERE slug =')) {
            const cafe = state.cafes.find((c) => c.slug === values[0]);
            return cafe ? [{ ...cafe }] : [];
        }

        // Cafes insert
        if (q.startsWith('INSERT INTO cafes')) {
            const [id, slug, name, password] = values;
            if (state.cafes.some((c) => c.slug === slug)) {
                const err = new Error('duplicate key');
                err.code = '23505';
                throw err;
            }
            const row = {
                id,
                slug,
                name,
                password,
                theme: 'japandi',
                logo_url: null,
                upi_id: '',
                upi_payee_name: '',
                token_version: 1,
                created_at: nowIso,
            };
            state.cafes.push(row);
            return [{ ...row }];
        }

        // Cafes password + token_version atomic update
        if (q.startsWith('UPDATE cafes SET password =') && q.includes('AND password =')) {
            const [hashed, slug, currentHash] = values;
            const cafe = state.cafes.find((c) => c.slug === slug && c.password === currentHash);
            if (!cafe) return [];
            cafe.password = hashed;
            cafe.token_version = (cafe.token_version ?? 1) + 1;
            return [{ id: cafe.id, slug: cafe.slug, token_version: cafe.token_version }];
        }

        if (q.startsWith('UPDATE cafes SET password =') && q.includes('WHERE slug =')) {
            const [hashed, nextVer, slug, requiredUserId, requiredCafeSlug, requiredHash] = values;
            if (q.includes('EXISTS ( SELECT 1 FROM cafe_users')) {
                const ownerMatched = state.cafeUsers.some(
                    (u) =>
                        u.id === requiredUserId &&
                        u.cafe_id === requiredCafeSlug &&
                        u.password_hash === requiredHash &&
                        u.role === 'owner'
                );
                if (!ownerMatched) return [];
            }
            const cafe = state.cafes.find((c) => c.slug === slug);
            if (cafe) {
                cafe.password = hashed;
                cafe.token_version = Number(nextVer);
            }
            return [];
        }

        // Cafes profile update
        if (q.startsWith('UPDATE cafes SET name = COALESCE(')) {
            const hasOrderCode = q.includes('order_code_enabled = CASE');
            const hasGst = q.includes('gst_enabled = CASE');
            const [nextName, hasLogoUpdate, nextLogoUrl] = values;
            const cafe = state.cafes.find((c) => c.slug === values[values.length - 1]);
            if (!cafe) return [];
            if (nextName !== null && nextName !== undefined) cafe.name = nextName;
            if (hasLogoUpdate) cafe.logo_url = nextLogoUrl;
            if (hasOrderCode && values[3]) cafe.order_code_enabled = Boolean(values[4]);
            if (hasGst) {
                const offset = hasOrderCode ? 5 : 3;
                if (values[offset]) {
                    cafe.gst_enabled = Boolean(values[offset + 1]);
                    cafe.gstin = values[offset + 2];
                    cafe.gst_rate = Number(values[offset + 3]);
                }
            }
            return [{ ...cafe }];
        }

        // Audit log inserts
        if (q.startsWith('INSERT INTO cafe_audit_logs')) {
            state.auditLogs.cafe.push({
                id: values[0],
                cafe_slug: values[1],
                actor_user_id: values[2],
                actor_name: values[3],
                actor_role: values[4],
                action: values[5],
                target_type: values[6],
                target_id: values[7],
                ip: values[8],
                details: values[9],
            });
            return [];
        }
        if (q.startsWith('INSERT INTO password_audit_logs')) {
            state.auditLogs.password.push({
                id: values[0],
                cafe_slug: values[1],
                ip: values.length > 5 ? values[4] : values[2],
                success: values.length > 5 ? values[5] : values[3],
                reason: values.length > 5 ? values[6] : values[4],
            });
            return [];
        }
        if (q.startsWith('INSERT INTO payment_audit_logs')) {
            state.auditLogs.payment.push({
                id: values[0],
                cafe_slug: values[1],
                order_id: values[2],
                action: values[3],
                actor: values[4],
                actor_user_id: values.length > 7 ? values[5] : '',
                actor_name: values.length > 7 ? values[6] : '',
            });
            return [];
        }
        if (q.startsWith('INSERT INTO upi_settings_audit_logs')) {
            state.auditLogs.upi.push({ id: values[0], cafe_slug: values[1], reason: values[values.length - 1] });
            return [];
        }

        // Tables lookup (public)
        if (q.includes('FROM cafe_tables WHERE cafe_id =') && q.includes('AND id =')) {
            const [cafeId, tableId] = values;
            const t = state.tables.find((row) => row.cafe_id === cafeId && row.id === tableId);
            return t ? [{ ...t }] : [];
        }
        if (q.includes('FROM cafe_tables WHERE id =') && q.includes('AND cafe_id =')) {
            const [tableId, cafeId] = values;
            const t = state.tables.find((row) => row.id === tableId && row.cafe_id === cafeId);
            return t ? [{ ...t }] : [];
        }
        if (q.startsWith('SELECT * FROM cafe_tables WHERE cafe_id =')) {
            return state.tables.filter((t) => t.cafe_id === values[0]).map((t) => ({ ...t }));
        }
        if (q.startsWith('SELECT id FROM cafe_tables WHERE cafe_id =') && q.includes('AND table_number =')) {
            const t = state.tables.find((row) => row.cafe_id === values[0] && row.table_number === values[1]);
            return t ? [{ id: t.id }] : [];
        }
        if (q.startsWith('INSERT INTO cafe_tables')) {
            const [id, table_number, cafe_id, qr_code_data] = values;
            const row = { id, table_number, cafe_id, qr_code_data, created_at: nowIso };
            state.tables.push(row);
            return [{ ...row }];
        }
        if (q.startsWith('DELETE FROM cafe_tables WHERE id =')) {
            const [id, cafeId] = values;
            const idx = state.tables.findIndex((t) => t.id === id && t.cafe_id === cafeId);
            if (idx === -1) return [];
            const [removed] = state.tables.splice(idx, 1);
            return [{ id: removed.id }];
        }

        // Categories
        if (q.startsWith('SELECT id FROM categories WHERE id =') && q.includes('AND cafe_id =')) {
            const cat = state.categories.find((c) => c.id === values[0] && c.cafe_id === values[1]);
            return cat ? [{ id: cat.id }] : [];
        }
        if (q.startsWith('SELECT * FROM categories WHERE cafe_id =')) {
            return state.categories.filter((c) => c.cafe_id === values[0]).map((c) => ({ ...c }));
        }
        if (q.startsWith('INSERT INTO categories')) {
            const [id, name, cafe_id] = values;
            const row = { id, name, cafe_id, created_at: nowIso };
            state.categories.push(row);
            return [{ ...row }];
        }
        if (q.startsWith('UPDATE categories SET name =')) {
            const [name, id, cafeId] = values;
            const cat = state.categories.find((c) => c.id === id && c.cafe_id === cafeId);
            if (!cat) return [];
            cat.name = name;
            return [{ ...cat }];
        }
        if (q.startsWith('DELETE FROM categories WHERE id =')) {
            const [id, cafeId] = values;
            const idx = state.categories.findIndex((c) => c.id === id && c.cafe_id === cafeId);
            if (idx === -1) return [];
            state.categories.splice(idx, 1);
            return [];
        }

        // Menu items count by category
        if (q.startsWith('SELECT COUNT(*)::int AS count FROM menu_items WHERE category_id =')) {
            const [catId, cafeId] = values;
            const count = state.menuItems.filter((m) => m.category_id === catId && m.cafe_id === cafeId).length;
            return [{ count }];
        }

        // Menu items select by ids (orders)
        if (q.includes('FROM menu_items WHERE cafe_id =') && q.includes('id = ANY(')) {
            const cafeId = values[0];
            const requestedIds = Array.isArray(values[1]) ? values[1] : [];
            const whereClause = q.split('WHERE')[1] || '';
            const requireAvailable = whereClause.includes('is_available');
            return state.menuItems
                .filter((m) =>
                    m.cafe_id === cafeId &&
                    requestedIds.includes(m.id) &&
                    (!requireAvailable || m.is_available !== false)
                )
                .map((m) => ({ ...m }));
        }

        // Menu item select by id + cafe_id
        if (q.startsWith('SELECT * FROM menu_items WHERE id =') && q.includes('AND cafe_id =')) {
            const m = state.menuItems.find((row) => row.id === values[0] && row.cafe_id === values[1]);
            return m ? [{ ...m }] : [];
        }
        if (q.startsWith('SELECT * FROM menu_items WHERE cafe_id =')) {
            const cafeId = values[0];
            const catId = values.length > 1 ? values[1] : null;
            return state.menuItems
                .filter((m) => m.cafe_id === cafeId && (!catId || m.category_id === catId))
                .map((m) => ({ ...m }));
        }
        if (q.startsWith('INSERT INTO menu_items')) {
            const [id, name, description, price, image_url, imagesJson, video_url, ingredientsJson, category_id, cafe_id, is_veg] = values;
            const is_available = values.length >= 12 ? Boolean(values[11]) : true;
            const row = {
                id,
                name,
                description,
                price: Number(price),
                image_url,
                images: typeof imagesJson === 'string' ? JSON.parse(imagesJson) : (imagesJson || []),
                video_url,
                ingredients: typeof ingredientsJson === 'string' ? JSON.parse(ingredientsJson) : (ingredientsJson || []),
                category_id,
                cafe_id,
                is_veg,
                is_available,
                created_at: nowIso,
            };
            state.menuItems.push(row);
            return [{ ...row }];
        }
        if (q.startsWith('UPDATE menu_items SET')) {
            const [name, description, price, image_url, imagesJson, video_url, ingredientsJson, category_id, is_veg] = values;
            const hasAvail = q.includes('is_available =');
            const is_available = hasAvail ? values[9] : undefined;
            const id = hasAvail ? values[10] : values[9];
            const cafeId = hasAvail ? values[11] : values[10];
            const item = state.menuItems.find((m) => m.id === id && m.cafe_id === cafeId);
            if (!item) return [];
            item.name = name;
            item.description = description;
            item.price = Number(price);
            item.image_url = image_url;
            item.images = typeof imagesJson === 'string' ? JSON.parse(imagesJson) : [];
            item.video_url = video_url;
            item.ingredients = typeof ingredientsJson === 'string' ? JSON.parse(ingredientsJson) : [];
            item.category_id = category_id;
            item.is_veg = is_veg;
            if (hasAvail && typeof is_available === 'boolean') item.is_available = is_available;
            return [{ ...item }];
        }
        if (q.startsWith('DELETE FROM menu_items WHERE id =')) {
            const [id, cafeId] = values;
            const idx = state.menuItems.findIndex((m) => m.id === id && m.cafe_id === cafeId);
            if (idx === -1) return [];
            const [removed] = state.menuItems.splice(idx, 1);
            return [{ id: removed.id }];
        }

        // Orders: idempotency lookup
        if (q.startsWith('SELECT * FROM orders WHERE cafe_id =') && q.includes('idempotency_key =')) {
            const [cafeId, tableId, key] = values;
            const found = state.orders.find((o) => o.cafe_id === cafeId && o.table_id === tableId && o.idempotency_key === key);
            return found ? [{ ...found }] : [];
        }

        // Orders: expireStaleUpiOrders
        if (q.startsWith("UPDATE orders SET payment_status = 'expired'")) {
            const cafeId = values[0];
            for (const o of state.orders) {
                if (
                    o.cafe_id === cafeId &&
                    o.payment_method === 'upi' &&
                    o.payment_status === 'pending' &&
                    !o.payment_claimed_at &&
                    o.status !== 'cancelled' &&
                    o.expires_at &&
                    new Date(o.expires_at).getTime() <= state.nowMs
                ) {
                    o.payment_status = 'expired';
                    o.status = 'cancelled';
                    o.updated_at = nowIso;
                }
            }
            return [];
        }

        // Orders: insert
        if (q.startsWith('INSERT INTO orders')) {
            const hasIdempotencyCol = q.includes('idempotency_key');
            const hasPayloadHashCol = q.includes('idempotency_payload_hash');
            const hasGstCol = q.includes('gst_breakdown');
            let row;
            if (hasIdempotencyCol && hasPayloadHashCol && hasGstCol) {
                const [id, cafe_id, table_id, table_number, itemsJson, total_amount, gstBreakdownJson, payment_method, payment_reference, payment_token_hash, idempotency_key, idempotency_payload_hash, expires_at, notes, customer_name] = values;
                if (idempotency_key && state.orders.some((o) => o.cafe_id === cafe_id && o.table_id === table_id && o.idempotency_key === idempotency_key)) {
                    return [];
                }
                row = {
                    id,
                    cafe_id,
                    table_id,
                    table_number,
                    items: JSON.parse(itemsJson),
                    total_amount: Number(total_amount),
                    gst_breakdown: gstBreakdownJson ? JSON.parse(gstBreakdownJson) : null,
                    payment_status: 'pending',
                    payment_method,
                    payment_utr: null,
                    payment_reference,
                    payment_claimed_at: null,
                    payment_verified_at: null,
                    payment_verified_by: '',
                    payment_token_hash,
                    idempotency_key,
                    idempotency_payload_hash: idempotency_payload_hash || null,
                    expires_at,
                    status: 'pending',
                    notes,
                    customer_name,
                    created_at: nowIso,
                    updated_at: nowIso,
                };
            } else if (hasIdempotencyCol && hasGstCol) {
                const [id, cafe_id, table_id, table_number, itemsJson, total_amount, gstBreakdownJson, payment_method, payment_reference, payment_token_hash, idempotency_key, expires_at, notes, customer_name] = values;
                if (idempotency_key && state.orders.some((o) => o.cafe_id === cafe_id && o.table_id === table_id && o.idempotency_key === idempotency_key)) {
                    return [];
                }
                row = {
                    id,
                    cafe_id,
                    table_id,
                    table_number,
                    items: JSON.parse(itemsJson),
                    total_amount: Number(total_amount),
                    gst_breakdown: gstBreakdownJson ? JSON.parse(gstBreakdownJson) : null,
                    payment_status: 'pending',
                    payment_method,
                    payment_utr: null,
                    payment_reference,
                    payment_claimed_at: null,
                    payment_verified_at: null,
                    payment_verified_by: '',
                    payment_token_hash,
                    idempotency_key,
                    expires_at,
                    status: 'pending',
                    notes,
                    customer_name,
                    created_at: nowIso,
                    updated_at: nowIso,
                };
            } else if (hasIdempotencyCol) {
                const [id, cafe_id, table_id, table_number, itemsJson, total_amount, payment_method, payment_reference, payment_token_hash, idempotency_key, expires_at, notes, customer_name] = values;
                if (idempotency_key && state.orders.some((o) => o.cafe_id === cafe_id && o.table_id === table_id && o.idempotency_key === idempotency_key)) {
                    return [];
                }
                row = {
                    id,
                    cafe_id,
                    table_id,
                    table_number,
                    items: JSON.parse(itemsJson),
                    total_amount: Number(total_amount),
                    payment_status: 'pending',
                    payment_method,
                    payment_utr: null,
                    payment_reference,
                    payment_claimed_at: null,
                    payment_verified_at: null,
                    payment_verified_by: '',
                    payment_token_hash,
                    idempotency_key,
                    expires_at,
                    status: 'pending',
                    notes,
                    customer_name,
                    created_at: nowIso,
                    updated_at: nowIso,
                };
            } else {
                const [id, cafe_id, table_id, table_number, itemsJson, total_amount, payment_method, payment_reference, payment_token_hash, expires_at, notes, customer_name] = values;
                row = {
                    id,
                    cafe_id,
                    table_id,
                    table_number,
                    items: JSON.parse(itemsJson),
                    total_amount: Number(total_amount),
                    payment_status: 'pending',
                    payment_method,
                    payment_utr: null,
                    payment_reference,
                    payment_claimed_at: null,
                    payment_verified_at: null,
                    payment_verified_by: '',
                    payment_token_hash,
                    idempotency_key: null,
                    expires_at,
                    status: 'pending',
                    notes,
                    customer_name,
                    created_at: nowIso,
                    updated_at: nowIso,
                };
            }
            state.orders.push(row);
            return [{ ...row }];
        }

        // Orders: select by id (with optional late_window_closed computed column)
        if (q.startsWith('SELECT *') && q.includes('FROM orders WHERE id =')) {
            const orderId = values.find((v) => typeof v === 'string' && state.orders.some((o) => o.id === v)) || values[values.length - 1];
            const found = state.orders.find((o) => o.id === orderId);
            if (!found) return [];
            const copy = { ...found };
            if (q.includes('late_window_closed')) {
                const graceMin = Number(values[0]) || 30;
                copy.late_window_closed = !found.expires_at || (new Date(found.expires_at).getTime() + graceMin * 60_000 < state.nowMs);
            }
            return [copy];
        }

        // Orders: select by id + cafe_id
        if (q.includes('FROM orders WHERE id =') && q.includes('AND cafe_id =')) {
            const found = state.orders.find((o) => o.id === values[0] && o.cafe_id === values[1]);
            return found ? [{ ...found }] : [];
        }

        // Orders: duplicate UTR lookup
        if (q.startsWith('SELECT id FROM orders WHERE cafe_id =') && q.includes('payment_utr =')) {
            const [cafeId, utr, excludeId] = values;
            const dup = state.orders.find((o) => o.cafe_id === cafeId && o.payment_utr === utr && o.id !== excludeId);
            return dup ? [{ id: dup.id }] : [];
        }

        // Orders: claim UTR update
        if (q.startsWith('UPDATE orders SET payment_utr =')) {
            const [utr, orderId, cafeId] = values;
            const graceMin = values.length >= 4 ? Number(values[3]) || 30 : 30;
            const o = state.orders.find((row) =>
                row.id === orderId &&
                row.cafe_id === cafeId &&
                row.payment_method === 'upi' &&
                ['pending', 'expired'].includes(row.payment_status) &&
                (row.status !== 'cancelled' || row.payment_status === 'expired')
            );
            if (!o) return [];
            if (o.payment_status === 'expired') {
                if (!o.expires_at || new Date(o.expires_at).getTime() + graceMin * 60_000 < state.nowMs) {
                    return [];
                }
            }
            if (state.orders.some((other) => other.cafe_id === cafeId && other.payment_utr === utr && other.id !== orderId)) {
                const err = new Error('duplicate utr');
                err.code = '23505';
                throw err;
            }
            if (o.payment_status === 'expired') {
                o.status = 'pending';
            }
            o.payment_utr = utr;
            o.payment_status = 'claimed';
            o.payment_claimed_at = o.payment_claimed_at || nowIso;
            o.updated_at = nowIso;
            return [{ ...o }];
        }

        // Orders: approve payment
        if (q.startsWith("UPDATE orders SET payment_status = 'paid'")) {
            const [verifiedBy, orderId, cafeId] = values;
            const o = state.orders.find((row) =>
                row.id === orderId &&
                row.cafe_id === cafeId &&
                ['pending', 'claimed'].includes(row.payment_status) &&
                row.status !== 'cancelled'
            );
            if (!o) return [];
            o.payment_status = 'paid';
            if (o.status === 'pending') o.status = 'confirmed';
            o.payment_verified_at = nowIso;
            o.payment_verified_by = verifiedBy;
            o.updated_at = nowIso;
            return [{ ...o }];
        }

        // Orders: reject payment
        if (q.startsWith("UPDATE orders SET payment_status = 'rejected'")) {
            const [verifiedBy, orderId, cafeId] = values;
            const o = state.orders.find((row) =>
                row.id === orderId &&
                row.cafe_id === cafeId &&
                ['pending', 'claimed'].includes(row.payment_status) &&
                !['completed', 'cancelled'].includes(row.status)
            );
            if (!o) return [];
            o.payment_status = 'rejected';
            o.status = 'cancelled';
            o.payment_verified_at = nowIso;
            o.payment_verified_by = verifiedBy;
            o.updated_at = nowIso;
            return [{ ...o }];
        }

        // Orders: generic status/payment transition
        if (q.startsWith('UPDATE orders SET status = COALESCE(')) {
            const [nextStatus, nextPaymentStatus, markVerified, verifiedBy, , orderId, cafeId, expectedStatus, expectedPaymentStatus] = values;
            const o = state.orders.find((row) =>
                row.id === orderId &&
                row.cafe_id === cafeId &&
                row.status === expectedStatus &&
                row.payment_status === expectedPaymentStatus
            );
            if (!o) return [];
            if (nextStatus !== null && nextStatus !== undefined) o.status = nextStatus;
            if (nextPaymentStatus !== null && nextPaymentStatus !== undefined) o.payment_status = nextPaymentStatus;
            if (markVerified) {
                o.payment_verified_at = nowIso;
                o.payment_verified_by = verifiedBy;
            }
            o.updated_at = nowIso;
            return [{ ...o }];
        }

        // Orders list
        if (q.startsWith('SELECT * FROM orders WHERE cafe_id =')) {
            const [cafeId, limit] = values;
            return state.orders
                .filter((o) => o.cafe_id === cafeId)
                .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
                .slice(0, Number(limit) || 200)
                .map((o) => ({ ...o }));
        }

        throw new Error(`MockDB unhandled SQL: ${q}`);
    }

    sql.transaction = async (fn) => {
        const queries = fn(sql);
        return Promise.all(queries);
    };

    return sql;
}

export function buildRealDbModuleExports(getSqlImpl) {
    return {
        getSql: () => getSqlImpl(),
        ensureSchema: async () => {},
        mapCategory: (row) => ({
            id: row.id,
            name: row.name,
            cafeId: row.cafe_id,
            createdAt: row.created_at,
        }),
        mapMenuItem: (row) => ({
            id: row.id,
            name: row.name,
            description: row.description || '',
            price: Number(row.price),
            imageUrl: row.image_url || '',
            images: Array.isArray(row.images) ? row.images : [],
            videoUrl: row.video_url || '',
            ingredients: Array.isArray(row.ingredients) ? row.ingredients : [],
            categoryId: row.category_id,
            cafeId: row.cafe_id,
            ...(typeof row.is_veg === 'boolean' ? { isVeg: row.is_veg } : {}),
            isAvailable: row.is_available !== false,
            createdAt: row.created_at,
        }),
        mapTable: (row) => ({
            id: row.id,
            tableNumber: row.table_number,
            cafeId: row.cafe_id,
            qrCodeData: row.qr_code_data || '',
            createdAt: row.created_at,
        }),
        mapOrder: (row) => ({
            id: row.id,
            cafeId: row.cafe_id,
            tableId: row.table_id,
            tableNumber: row.table_number || '',
            items: Array.isArray(row.items) ? row.items : [],
            totalAmount: Number(row.total_amount),
            gstBreakdown: row.gst_breakdown || null,
            paymentStatus: row.payment_status || 'pending',
            paymentMethod: row.payment_method || 'counter',
            paymentUtr: row.payment_utr || '',
            paymentReference: row.payment_reference || '',
            paymentClaimedAt: row.payment_claimed_at || null,
            paymentVerifiedAt: row.payment_verified_at || null,
            paymentVerifiedBy: row.payment_verified_by || '',
            expiresAt: row.expires_at || null,
            status: row.status || 'pending',
            notes: row.notes || '',
            customerName: row.customer_name || 'Guest',
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        }),
        expireStaleUpiOrders: async (sql, cafeId) => {
            await sql`
                UPDATE orders
                SET
                    payment_status = 'expired',
                    status = 'cancelled',
                    updated_at = NOW()
                WHERE cafe_id = ${cafeId}
                  AND payment_method = 'upi'
                  AND payment_status = 'pending'
                  AND payment_claimed_at IS NULL
                  AND status <> 'cancelled'
                  AND expires_at IS NOT NULL
                  AND expires_at <= NOW()
            `.catch(() => {});
        },
    };
}
