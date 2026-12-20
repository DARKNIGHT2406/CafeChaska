-- Migration 007: Signup trial abuse prevention and email verification enforcement for self-serve accounts

ALTER TABLE cafe_users
    ADD COLUMN IF NOT EXISTS email_verification_required BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE cafe_users
    ADD COLUMN IF NOT EXISTS phone_normalized TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS trial_claims (
    id TEXT PRIMARY KEY,
    cafe_slug TEXT NOT NULL,
    email_normalized TEXT NOT NULL DEFAULT '',
    phone_normalized TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_trial_claims_email
    ON trial_claims (email_normalized)
    WHERE email_normalized <> '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_trial_claims_phone
    ON trial_claims (phone_normalized)
    WHERE phone_normalized <> '';
