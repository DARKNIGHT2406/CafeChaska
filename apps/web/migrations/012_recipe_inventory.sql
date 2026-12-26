-- 012_recipe_inventory.sql
-- Additive schema for optional Recipe (SOP)-based automatic inventory deduction.

ALTER TABLE cafes ADD COLUMN IF NOT EXISTS recipe_inventory_enabled BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS ingredients (
    id TEXT PRIMARY KEY,
    cafe_id TEXT NOT NULL,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    base_unit TEXT NOT NULL CHECK (base_unit IN ('g', 'ml', 'pcs')),
    current_stock NUMERIC(14, 3) NOT NULL DEFAULT 0,
    low_stock_threshold NUMERIC(14, 3) NOT NULL DEFAULT 0 CHECK (low_stock_threshold >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ingredients_cafe_name_key ON ingredients (cafe_id, name_key);
CREATE INDEX IF NOT EXISTS idx_ingredients_cafe_name ON ingredients (cafe_id, name ASC);

CREATE TABLE IF NOT EXISTS menu_item_recipes (
    id TEXT PRIMARY KEY,
    cafe_id TEXT NOT NULL,
    menu_item_id TEXT NOT NULL,
    ingredient_id TEXT NOT NULL,
    quantity_per_unit NUMERIC(14, 3) NOT NULL CHECK (quantity_per_unit > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_recipes_cafe_item_ingredient ON menu_item_recipes (cafe_id, menu_item_id, ingredient_id);
CREATE INDEX IF NOT EXISTS idx_recipes_cafe_item ON menu_item_recipes (cafe_id, menu_item_id);
CREATE INDEX IF NOT EXISTS idx_recipes_cafe_ingredient ON menu_item_recipes (cafe_id, ingredient_id);

CREATE TABLE IF NOT EXISTS stock_ledger (
    id TEXT PRIMARY KEY,
    cafe_id TEXT NOT NULL,
    ingredient_id TEXT NOT NULL,
    change_qty NUMERIC(14, 3) NOT NULL,
    balance_after NUMERIC(14, 3),
    reason TEXT NOT NULL CHECK (
        reason IN ('purchase', 'order_deduct', 'order_cancel_reversal', 'wastage', 'physical_adjustment')
    ),
    ref_id TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_ledger_order_idempotency
    ON stock_ledger (cafe_id, reason, ref_id)
    WHERE reason IN ('order_deduct', 'order_cancel_reversal') AND ref_id <> '';
CREATE INDEX IF NOT EXISTS idx_stock_ledger_cafe_created ON stock_ledger (cafe_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_ledger_cafe_ing_created ON stock_ledger (cafe_id, ingredient_id, created_at DESC);
