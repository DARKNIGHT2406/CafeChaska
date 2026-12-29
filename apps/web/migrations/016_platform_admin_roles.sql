-- Phase 2: Multi-admin RBAC roles on platform_admins ('super_admin' vs 'support')

ALTER TABLE platform_admins
    ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'super_admin'
    CHECK (role IN ('super_admin', 'support'));
