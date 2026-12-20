import { neon } from '@neondatabase/serverless';

let _sqlClient = null;
let _sqlUrl = null;
let _bridgeClient = null;
let _bridgeKey = null;

function normalizeBridgeParam(val) {
    if (val === undefined) return null;
    if (val instanceof Date) return val.toISOString();
    return val;
}

function buildBridgeQuery(strings, values) {
    let text = '';
    const params = [];
    for (let i = 0; i < strings.length; i++) {
        text += strings[i];
        if (i < values.length) {
            params.push(normalizeBridgeParam(values[i]));
            text += `$${params.length}`;
        }
    }
    return { text, params };
}

function createTestBridgeSql(bridgeUrl, bridgeToken) {
    if (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') {
        throw new Error('Test-only SQL bridge cannot activate in production');
    }
    const parsed = new URL(bridgeUrl);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
        throw new Error('Test-only SQL bridge must target a loopback host');
    }
    if (!bridgeToken) {
        throw new Error('CAFECHASKA_TEST_SQL_BRIDGE_TOKEN is required for test SQL bridge');
    }

    const postBridge = async (payload) => {
        const res = await fetch(bridgeUrl, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-test-bridge-token': bridgeToken,
            },
            body: JSON.stringify(payload),
            cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(data.message || `Test SQL bridge failed (${res.status})`);
            if (data.code) err.code = data.code;
            throw err;
        }
        return data;
    };

    async function sql(strings, ...values) {
        const query = buildBridgeQuery(strings, values);
        const data = await postBridge({ mode: 'query', ...query });
        return data.rows || [];
    }

    sql.transaction = async (callback) => {
        const queued = [];
        const tx = (strings, ...values) => {
            queued.push(buildBridgeQuery(strings, values));
            return queued.length - 1;
        };
        const returned = callback(tx);
        const descriptors = Array.isArray(returned) && returned.every((item) => typeof item !== 'number')
            ? returned
            : queued;
        const data = await postBridge({ mode: 'transaction', queries: descriptors });
        return data.results || [];
    };

    return sql;
}

export function getSql() {
    const bridgeUrl = process.env.CAFECHASKA_TEST_SQL_BRIDGE_URL;
    if (bridgeUrl) {
        if (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') {
            throw new Error('Test-only SQL bridge cannot activate in production');
        }
        const bridgeToken = process.env.CAFECHASKA_TEST_SQL_BRIDGE_TOKEN || '';
        const cacheKey = `${bridgeUrl}|${bridgeToken}`;
        if (!_bridgeClient || _bridgeKey !== cacheKey) {
            _bridgeClient = createTestBridgeSql(bridgeUrl, bridgeToken);
            _bridgeKey = cacheKey;
        }
        return _bridgeClient;
    }

    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) {
        throw new Error('DATABASE_URL is not configured');
    }
    if (!_sqlClient || _sqlUrl !== url) {
        _sqlClient = neon(url);
        _sqlUrl = url;
    }
    return _sqlClient;
}

/**
 * Schema DDL now lives in apps/web/migrations/ and runs via `npm run migrate`.
 * Kept as a no-op so route handlers perform zero DDL during serverless requests.
 */
export async function ensureSchema() {
    return undefined;
}

export function mapCategory(row) {
    return {
        id: row.id,
        name: row.name,
        cafeId: row.cafe_id,
        createdAt: row.created_at,
    };
}

export function mapMenuItem(row) {
    return {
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
    };
}

export function mapTable(row) {
    return {
        id: row.id,
        tableNumber: row.table_number,
        cafeId: row.cafe_id,
        qrCodeData: row.qr_code_data || '',
        createdAt: row.created_at,
    };
}

export function mapOrder(row) {
    return {
        id: row.id,
        cafeId: row.cafe_id,
        tableId: row.table_id,
        tableNumber: row.table_number || '',
        items: Array.isArray(row.items) ? row.items : [],
        totalAmount: Number(row.total_amount),
        gstBreakdown: row.gst_breakdown || null,
        gstInvoiceNumber: row.gst_invoice_number || '',
        gstInvoiceIssuedAt: row.gst_invoice_issued_at || null,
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
    };
}

/**
 * Transitions expired unpaid online UPI orders without ever auto-deleting or expiring claimed payments.
 */
export async function expireStaleUpiOrders(sql, cafeId) {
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
}
