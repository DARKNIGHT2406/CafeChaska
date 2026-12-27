-- 013_recipe_sync_failures.sql
-- Additive audit/retry queue for failed recipe inventory deductions and cancel reversals.
-- Ensures customer/staff order updates never fail on stock sync errors while letting owners/managers retry idempotently.

CREATE TABLE IF NOT EXISTS recipe_sync_failures (
    id TEXT PRIMARY KEY,
    cafe_id TEXT NOT NULL,
    order_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('deduct', 'reverse')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved')),
    error_code TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 1,
    last_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,
    resolved_by TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_recipe_sync_failures_order_op
    ON recipe_sync_failures (cafe_id, order_id, operation);

CREATE INDEX IF NOT EXISTS idx_recipe_sync_failures_cafe_status
    ON recipe_sync_failures (cafe_id, status, last_attempt_at DESC);
