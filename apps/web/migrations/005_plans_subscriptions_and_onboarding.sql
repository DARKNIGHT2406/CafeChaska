-- 005_plans_subscriptions_and_onboarding.sql
-- SaaS plans, cafe subscriptions (grandfathered legacy backfill), Razorpay webhook idempotency, and ToS acceptances.

CREATE TABLE IF NOT EXISTS plans (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    price_inr_monthly INTEGER NOT NULL DEFAULT 0,
    razorpay_plan_id TEXT DEFAULT '',
    limits JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO plans (code, name, price_inr_monthly, razorpay_plan_id, limits, is_active)
VALUES
    ('legacy', 'Legacy (Grandfathered)', 0, '', '{"tables":999,"team":50,"grandfathered":true}'::jsonb, false),
    ('starter', 'Starter', 499, '', '{"tables":15,"team":5}'::jsonb, true),
    ('growth', 'Growth', 999, '', '{"tables":100,"team":25}'::jsonb, true)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY,
    cafe_slug TEXT UNIQUE NOT NULL,
    plan_code TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'suspended', 'canceled')),
    trial_ends_at TIMESTAMPTZ,
    current_period_end TIMESTAMPTZ,
    grace_ends_at TIMESTAMPTZ,
    cancel_at_period_end BOOLEAN NOT NULL DEFAULT false,
    razorpay_subscription_id TEXT DEFAULT '',
    razorpay_customer_id TEXT DEFAULT '',
    last_webhook_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_rzp_sub ON subscriptions (razorpay_subscription_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON subscriptions (status);

-- Grandfather all existing cafes onto active 'legacy' subscription (never locked)
INSERT INTO subscriptions (id, cafe_slug, plan_code, status, created_at, updated_at)
SELECT
    'sub-legacy-' || c.slug,
    c.slug,
    'legacy',
    'active',
    COALESCE(c.created_at, NOW()),
    NOW()
FROM cafes c
ON CONFLICT (cafe_slug) DO NOTHING;

CREATE TABLE IF NOT EXISTS billing_events (
    id TEXT PRIMARY KEY,
    provider_event_id TEXT UNIQUE NOT NULL,
    event_type TEXT NOT NULL,
    cafe_slug TEXT DEFAULT '',
    event_created_at TIMESTAMPTZ,
    processed_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_billing_events_cafe ON billing_events (cafe_slug, processed_at DESC);

CREATE TABLE IF NOT EXISTS tos_acceptances (
    id TEXT PRIMARY KEY,
    cafe_slug TEXT NOT NULL,
    user_id TEXT NOT NULL,
    document TEXT NOT NULL,
    version TEXT NOT NULL,
    accepted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ip TEXT DEFAULT 'unknown'
);
CREATE INDEX IF NOT EXISTS idx_tos_acceptances_cafe ON tos_acceptances (cafe_slug, accepted_at DESC);
