-- 010_superadmin_temp_password.sql
-- Support expiring one-time temporary passwords issued during onboarding or super-admin account recovery.

ALTER TABLE cafe_users ADD COLUMN IF NOT EXISTS temp_password_expires_at TIMESTAMPTZ;
