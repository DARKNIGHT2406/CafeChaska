-- 004_owner_contact_and_reset_tokens.sql
-- Owner email/phone verification, single-use password reset tokens, and email send outbox.

ALTER TABLE cafe_users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
ALTER TABLE cafe_users ADD COLUMN IF NOT EXISTS phone TEXT DEFAULT '';

ALTER TABLE cafes ADD COLUMN IF NOT EXISTS owner_email TEXT;
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS owner_phone TEXT DEFAULT '';
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS owner_email_verified_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS email_verification_codes (
    id TEXT PRIMARY KEY,
    cafe_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    email TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_email_verif_user_created ON email_verification_codes (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id TEXT PRIMARY KEY,
    token_hash TEXT UNIQUE NOT NULL,
    user_id TEXT NOT NULL,
    cafe_id TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    ip TEXT DEFAULT 'unknown',
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pw_reset_user ON password_reset_tokens (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS email_outbox (
    id TEXT PRIMARY KEY,
    cafe_slug TEXT DEFAULT '',
    recipient TEXT NOT NULL,
    template TEXT NOT NULL,
    provider TEXT NOT NULL,
    status TEXT NOT NULL,
    provider_message_id TEXT DEFAULT '',
    error_code TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_email_outbox_cafe ON email_outbox (cafe_slug, created_at DESC);
