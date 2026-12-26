-- 011_daily_inventory.sql
-- Per-cafe daily manual inventory tracking (owner & manager only, zero order auto-deduction).

CREATE TABLE IF NOT EXISTS daily_inventory (
    id TEXT PRIMARY KEY,
    cafe_id TEXT NOT NULL,
    entry_date DATE NOT NULL,
    item_name TEXT NOT NULL,
    item_key TEXT NOT NULL,
    unit TEXT NOT NULL,
    opening_stock NUMERIC(12, 3) NOT NULL CHECK (opening_stock >= 0),
    purchased_stock NUMERIC(12, 3) NOT NULL DEFAULT 0 CHECK (purchased_stock >= 0),
    closing_stock NUMERIC(12, 3) NOT NULL CHECK (closing_stock >= 0),
    used_stock NUMERIC(12, 3) NOT NULL,
    closing_over_available BOOLEAN NOT NULL DEFAULT false,
    notes TEXT DEFAULT '',
    updated_by TEXT DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_inventory_cafe_date_item ON daily_inventory (cafe_id, entry_date, item_key);
CREATE INDEX IF NOT EXISTS idx_daily_inventory_cafe_date ON daily_inventory (cafe_id, entry_date DESC, item_name ASC);
CREATE INDEX IF NOT EXISTS idx_daily_inventory_cafe_item_latest ON daily_inventory (cafe_id, item_key, entry_date DESC);
