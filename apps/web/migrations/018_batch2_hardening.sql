-- 018_batch2_hardening.sql
-- Batch 2 hardening: distinguish manual platform admin suspensions from gateway payment halts.

ALTER TABLE subscriptions
    ADD COLUMN IF NOT EXISTS suspended_by_admin BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE recipe_sync_failures
    ADD COLUMN IF NOT EXISTS retry_locked_until TIMESTAMPTZ;
