-- 018_batch2_hardening.sql
-- Batch 2 hardening: distinguish manual platform admin suspensions from gateway payment halts.

ALTER TABLE subscriptions
    ADD COLUMN IF NOT EXISTS suspended_by_admin BOOLEAN NOT NULL DEFAULT false;
