-- 003_cafe_users_and_roles.sql
-- Multi-user accounts, RBAC roles (owner, manager, staff), and structured cafe audit logging.

CREATE TABLE IF NOT EXISTS cafe_users (
    id TEXT PRIMARY KEY,
    cafe_id TEXT NOT NULL,
    name TEXT NOT NULL,
    username TEXT NOT NULL,
    email TEXT,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'staff')),
    is_active BOOLEAN NOT NULL DEFAULT true,
    must_change_password BOOLEAN NOT NULL DEFAULT false,
    token_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    last_login_at TIMESTAMPTZ,
    UNIQUE (cafe_id, username)
);
CREATE INDEX IF NOT EXISTS idx_cafe_users_cafe_id ON cafe_users (cafe_id);
CREATE INDEX IF NOT EXISTS idx_cafe_users_cafe_role ON cafe_users (cafe_id, role);

-- Backfill one owner account per existing cafe from cafes.password (idempotent)
INSERT INTO cafe_users (
    id,
    cafe_id,
    name,
    username,
    email,
    password_hash,
    role,
    is_active,
    must_change_password,
    token_version,
    created_at
)
SELECT
    'owner-' || c.slug,
    c.slug,
    COALESCE(NULLIF(TRIM(c.name), ''), c.slug),
    'owner',
    NULL,
    c.password,
    'owner',
    true,
    false,
    COALESCE(c.token_version, 1),
    COALESCE(c.created_at, NOW())
FROM cafes c
ON CONFLICT (cafe_id, username) DO NOTHING;

CREATE TABLE IF NOT EXISTS cafe_audit_logs (
    id TEXT PRIMARY KEY,
    cafe_slug TEXT NOT NULL,
    actor_user_id TEXT DEFAULT '',
    actor_name TEXT DEFAULT '',
    actor_role TEXT DEFAULT '',
    action TEXT NOT NULL,
    target_type TEXT DEFAULT '',
    target_id TEXT DEFAULT '',
    ip TEXT DEFAULT 'unknown',
    details TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cafe_audit_cafe_created ON cafe_audit_logs (cafe_slug, created_at DESC);

ALTER TABLE payment_audit_logs ADD COLUMN IF NOT EXISTS actor_user_id TEXT DEFAULT '';
ALTER TABLE payment_audit_logs ADD COLUMN IF NOT EXISTS actor_name TEXT DEFAULT '';
ALTER TABLE upi_settings_audit_logs ADD COLUMN IF NOT EXISTS actor_user_id TEXT DEFAULT '';
ALTER TABLE upi_settings_audit_logs ADD COLUMN IF NOT EXISTS actor_name TEXT DEFAULT '';
ALTER TABLE password_audit_logs ADD COLUMN IF NOT EXISTS actor_user_id TEXT DEFAULT '';
ALTER TABLE password_audit_logs ADD COLUMN IF NOT EXISTS actor_name TEXT DEFAULT '';
