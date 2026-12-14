import { neon } from '@neondatabase/serverless';

let _sqlClient = null;
let _sqlUrl = null;

export function getSql() {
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
