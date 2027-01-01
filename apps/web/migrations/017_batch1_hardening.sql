-- 017_batch1_hardening.sql
-- Batch 1 hardening: store canonical payload hash for idempotent order retry verification.

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS idempotency_payload_hash TEXT;
