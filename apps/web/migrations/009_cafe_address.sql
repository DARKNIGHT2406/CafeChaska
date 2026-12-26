-- 009_cafe_address.sql
-- Optional cafe address for compact printed invoices/receipts.

ALTER TABLE cafes ADD COLUMN IF NOT EXISTS address TEXT DEFAULT '';
