import { neon } from '@neondatabase/serverless';

let _schemaPromise = null;

export function getSql() {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) {
        throw new Error('DATABASE_URL is not configured');
    }
    return neon(url);
}

export async function ensureSchema() {
    if (_schemaPromise) return _schemaPromise;

    _schemaPromise = (async () => {
        const sql = getSql();

        await sql`
            CREATE TABLE IF NOT EXISTS cafes (
                id TEXT PRIMARY KEY,
                slug TEXT UNIQUE NOT NULL,
                name TEXT NOT NULL,
                password TEXT NOT NULL,
                theme TEXT DEFAULT 'japandi',
                logo_url TEXT,
                upi_id TEXT DEFAULT '',
                upi_payee_name TEXT DEFAULT '',
                order_code_enabled BOOLEAN NOT NULL DEFAULT false,
                token_version INTEGER NOT NULL DEFAULT 1,
                created_at TIMESTAMPTZ DEFAULT NOW()
            )
        `;
        await sql`ALTER TABLE cafes ADD COLUMN IF NOT EXISTS logo_url TEXT`;
        await sql`ALTER TABLE cafes ADD COLUMN IF NOT EXISTS upi_id TEXT DEFAULT ''`;
        await sql`ALTER TABLE cafes ADD COLUMN IF NOT EXISTS upi_payee_name TEXT DEFAULT ''`;
        await sql`ALTER TABLE cafes ADD COLUMN IF NOT EXISTS order_code_enabled BOOLEAN NOT NULL DEFAULT false`;
        await sql`ALTER TABLE cafes ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1`;

        await sql`
            CREATE TABLE IF NOT EXISTS categories (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                cafe_id TEXT NOT NULL,
                created_at TIMESTAMPTZ DEFAULT NOW()
            )
        `;
        await sql`CREATE INDEX IF NOT EXISTS idx_categories_cafe_id ON categories (cafe_id)`;

        await sql`
            CREATE TABLE IF NOT EXISTS menu_items (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                price NUMERIC NOT NULL,
                image_url TEXT DEFAULT '',
                images JSONB DEFAULT '[]'::jsonb,
                video_url TEXT DEFAULT '',
                ingredients JSONB DEFAULT '[]'::jsonb,
                category_id TEXT NOT NULL,
                cafe_id TEXT NOT NULL,
                is_veg BOOLEAN,
                is_available BOOLEAN DEFAULT true,
                created_at TIMESTAMPTZ DEFAULT NOW()
            )
        `;
        await sql`ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS is_veg BOOLEAN`;
        await sql`ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS is_available BOOLEAN DEFAULT true`;
        await sql`CREATE INDEX IF NOT EXISTS idx_menu_items_cafe_cat ON menu_items (cafe_id, category_id)`;

        await sql`
            CREATE TABLE IF NOT EXISTS cafe_tables (
                id TEXT PRIMARY KEY,
                table_number TEXT NOT NULL,
                cafe_id TEXT NOT NULL,
                qr_code_data TEXT DEFAULT '',
                created_at TIMESTAMPTZ DEFAULT NOW(),
                UNIQUE (cafe_id, table_number)
            )
        `;
        await sql`CREATE INDEX IF NOT EXISTS idx_cafe_tables_cafe_id ON cafe_tables (cafe_id)`;

        await sql`
            CREATE TABLE IF NOT EXISTS orders (
                id TEXT PRIMARY KEY,
                cafe_id TEXT NOT NULL,
                table_id TEXT NOT NULL,
                table_number TEXT DEFAULT '',
                items JSONB NOT NULL,
                total_amount NUMERIC NOT NULL,
                payment_status TEXT DEFAULT 'pending',
                payment_method TEXT NOT NULL DEFAULT 'counter',
                payment_utr TEXT,
                payment_reference TEXT DEFAULT '',
                payment_claimed_at TIMESTAMPTZ,
                payment_verified_at TIMESTAMPTZ,
                payment_verified_by TEXT DEFAULT '',
                payment_token_hash TEXT DEFAULT '',
                idempotency_key TEXT,
                expires_at TIMESTAMPTZ,
                status TEXT DEFAULT 'pending',
                notes TEXT DEFAULT '',
                customer_name TEXT DEFAULT 'Guest',
                created_at TIMESTAMPTZ DEFAULT NOW(),
                updated_at TIMESTAMPTZ DEFAULT NOW()
            )
        `;
        await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'counter'`;
        await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_utr TEXT`;
        await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_reference TEXT DEFAULT ''`;
        await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_claimed_at TIMESTAMPTZ`;
        await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_verified_at TIMESTAMPTZ`;
        await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_verified_by TEXT DEFAULT ''`;
        await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_token_hash TEXT DEFAULT ''`;
        await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS idempotency_key TEXT`;
        await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ`;

        await sql`CREATE INDEX IF NOT EXISTS idx_orders_cafe_created ON orders (cafe_id, created_at DESC)`;
        await sql`CREATE INDEX IF NOT EXISTS idx_orders_cafe_status ON orders (cafe_id, status)`;
        await sql`CREATE INDEX IF NOT EXISTS idx_orders_cafe_updated ON orders (cafe_id, updated_at DESC)`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idempotency_unique ON orders (cafe_id, table_id, idempotency_key) WHERE idempotency_key IS NOT NULL`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_cafe_utr_unique ON orders (cafe_id, payment_utr) WHERE payment_utr IS NOT NULL AND payment_utr <> ''`;

        await sql`
            CREATE TABLE IF NOT EXISTS rate_limits (
                key TEXT PRIMARY KEY,
                count INT NOT NULL,
                reset_at TIMESTAMPTZ NOT NULL
            )
        `;
        await sql`CREATE INDEX IF NOT EXISTS idx_rate_limits_reset ON rate_limits (reset_at)`;

        await sql`
            CREATE TABLE IF NOT EXISTS upi_settings_audit_logs (
                id TEXT PRIMARY KEY,
                cafe_slug TEXT NOT NULL,
                old_upi_id TEXT DEFAULT '',
                new_upi_id TEXT DEFAULT '',
                old_payee_name TEXT DEFAULT '',
                new_payee_name TEXT DEFAULT '',
                ip TEXT NOT NULL,
                success BOOLEAN NOT NULL,
                reason TEXT DEFAULT '',
                created_at TIMESTAMPTZ DEFAULT NOW()
            )
        `;
        await sql`CREATE INDEX IF NOT EXISTS idx_upi_audit_cafe_created ON upi_settings_audit_logs (cafe_slug, created_at DESC)`;

        await sql`
            CREATE TABLE IF NOT EXISTS payment_audit_logs (
                id TEXT PRIMARY KEY,
                cafe_slug TEXT NOT NULL,
                order_id TEXT NOT NULL,
                action TEXT NOT NULL,
                actor TEXT NOT NULL,
                ip TEXT NOT NULL,
                details TEXT DEFAULT '',
                created_at TIMESTAMPTZ DEFAULT NOW()
            )
        `;
        await sql`CREATE INDEX IF NOT EXISTS idx_payment_audit_cafe_created ON payment_audit_logs (cafe_slug, created_at DESC)`;

        await sql`
            CREATE TABLE IF NOT EXISTS password_audit_logs (
                id TEXT PRIMARY KEY,
                cafe_slug TEXT NOT NULL,
                ip TEXT NOT NULL,
                success BOOLEAN NOT NULL,
                reason TEXT DEFAULT '',
                created_at TIMESTAMPTZ DEFAULT NOW()
            )
        `;
        await sql`CREATE INDEX IF NOT EXISTS idx_password_audit_cafe_created ON password_audit_logs (cafe_slug, created_at DESC)`;
    })().catch((err) => {
        _schemaPromise = null;
        throw err;
    });

    return _schemaPromise;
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
