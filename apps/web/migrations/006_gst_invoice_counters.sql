-- Phase 5: Per-cafe per-financial-year GST invoice sequential counters

CREATE TABLE IF NOT EXISTS gst_invoice_counters (
    cafe_slug TEXT NOT NULL,
    financial_year TEXT NOT NULL,
    last_seq INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (cafe_slug, financial_year)
);

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS gst_invoice_number TEXT NOT NULL DEFAULT '';

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS gst_invoice_issued_at TIMESTAMPTZ;
