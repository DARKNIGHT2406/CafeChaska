-- 001_schema_and_indexes.sql
-- Idempotent baseline schema, additive feature columns, and query performance indexes.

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
    gst_enabled BOOLEAN NOT NULL DEFAULT false,
    gstin TEXT DEFAULT '',
    gst_rate NUMERIC NOT NULL DEFAULT 5,
    token_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE cafes ADD COLUMN IF NOT EXISTS logo_url TEXT;
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS upi_id TEXT DEFAULT '';
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS upi_payee_name TEXT DEFAULT '';
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS order_code_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS gst_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS gstin TEXT DEFAULT '';
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS gst_rate NUMERIC NOT NULL DEFAULT 5;
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cafe_id TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_categories_cafe_id ON categories (cafe_id);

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
);
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS is_veg BOOLEAN;
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS is_available BOOLEAN DEFAULT true;
CREATE INDEX IF NOT EXISTS idx_menu_items_cafe_cat ON menu_items (cafe_id, category_id);

CREATE TABLE IF NOT EXISTS cafe_tables (
    id TEXT PRIMARY KEY,
    table_number TEXT NOT NULL,
    cafe_id TEXT NOT NULL,
    qr_code_data TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (cafe_id, table_number)
);
CREATE INDEX IF NOT EXISTS idx_cafe_tables_cafe_id ON cafe_tables (cafe_id);

CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    cafe_id TEXT NOT NULL,
    table_id TEXT,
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
    gst_breakdown JSONB,
    expires_at TIMESTAMPTZ,
    status TEXT DEFAULT 'pending',
    notes TEXT DEFAULT '',
    customer_name TEXT DEFAULT 'Guest',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'counter';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_utr TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_reference TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_claimed_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_verified_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_verified_by TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_token_hash TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS gst_breakdown JSONB;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE orders ALTER COLUMN table_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_cafe_created ON orders (cafe_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_cafe_status ON orders (cafe_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_cafe_updated ON orders (cafe_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_table_id ON orders (table_id);
CREATE INDEX IF NOT EXISTS idx_orders_upi_expiry ON orders (cafe_id, expires_at) WHERE payment_method = 'upi' AND payment_status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idempotency_unique ON orders (cafe_id, table_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_cafe_utr_unique ON orders (cafe_id, payment_utr) WHERE payment_utr IS NOT NULL AND payment_utr <> '';

CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT PRIMARY KEY,
    count INT NOT NULL,
    reset_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_reset ON rate_limits (reset_at);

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
);
CREATE INDEX IF NOT EXISTS idx_upi_audit_cafe_created ON upi_settings_audit_logs (cafe_slug, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_audit_logs (
    id TEXT PRIMARY KEY,
    cafe_slug TEXT NOT NULL,
    order_id TEXT NOT NULL,
    action TEXT NOT NULL,
    actor TEXT NOT NULL,
    ip TEXT NOT NULL,
    details TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payment_audit_cafe_created ON payment_audit_logs (cafe_slug, created_at DESC);

CREATE TABLE IF NOT EXISTS password_audit_logs (
    id TEXT PRIMARY KEY,
    cafe_slug TEXT NOT NULL,
    ip TEXT NOT NULL,
    success BOOLEAN NOT NULL,
    reason TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_password_audit_cafe_created ON password_audit_logs (cafe_slug, created_at DESC);
