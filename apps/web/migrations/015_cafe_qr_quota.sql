-- Phase 1B: Base 20 QR table quota + extra QR add-on quota per cafe (strictly additive & backward-compatible)
-- Existing cafes with >20 tables keep all existing tables; only new table creation enforces base_qr_limit + extra_qr_quota.

ALTER TABLE cafes ADD COLUMN IF NOT EXISTS base_qr_limit INTEGER NOT NULL DEFAULT 20;
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS extra_qr_quota INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_cafes_base_qr_limit'
          AND conrelid = 'cafes'::regclass
    ) THEN
        ALTER TABLE cafes
        ADD CONSTRAINT chk_cafes_base_qr_limit CHECK (base_qr_limit >= 1);
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_cafes_extra_qr_quota'
          AND conrelid = 'cafes'::regclass
    ) THEN
        ALTER TABLE cafes
        ADD CONSTRAINT chk_cafes_extra_qr_quota CHECK (extra_qr_quota >= 0);
    END IF;
END $$;
