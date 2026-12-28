-- Phase 1A: Super-Admin TOTP 2FA, single-use backup codes, and immutable audit log foundation
-- Safe additive migration (re-runnable). Note: platform_admins already has is_active and token_version.

ALTER TABLE platform_admins ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT;
ALTER TABLE platform_admins ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE platform_admins ADD COLUMN IF NOT EXISTS totp_last_used_step BIGINT;
ALTER TABLE platform_admins ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS platform_admin_backup_codes (
    id TEXT PRIMARY KEY,
    admin_id TEXT NOT NULL REFERENCES platform_admins(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_platform_admin_backup_codes_admin_unused
    ON platform_admin_backup_codes (admin_id, used_at);

ALTER TABLE platform_audit_logs ADD COLUMN IF NOT EXISTS before_state JSONB;
ALTER TABLE platform_audit_logs ADD COLUMN IF NOT EXISTS after_state JSONB;
ALTER TABLE platform_audit_logs ADD COLUMN IF NOT EXISTS reverts_log_id TEXT REFERENCES platform_audit_logs(id);

CREATE INDEX IF NOT EXISTS idx_platform_audit_reverts_log_id
    ON platform_audit_logs (reverts_log_id)
    WHERE reverts_log_id IS NOT NULL;

CREATE OR REPLACE FUNCTION prevent_platform_audit_logs_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'platform_audit_logs is append-only; % is not permitted', TG_OP;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_trigger
        WHERE tgname = 'trg_platform_audit_logs_immutable'
          AND tgrelid = 'platform_audit_logs'::regclass
    ) THEN
        CREATE TRIGGER trg_platform_audit_logs_immutable
        BEFORE UPDATE OR DELETE ON platform_audit_logs
        FOR EACH ROW
        EXECUTE FUNCTION prevent_platform_audit_logs_mutation();
    END IF;
END $$;
