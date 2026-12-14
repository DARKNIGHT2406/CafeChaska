-- 002_foreign_keys.sql
-- Run ONLY AFTER verifying zero orphan rows via: npm run report-orphans
-- Preserves order history (ON DELETE RESTRICT on cafes, ON DELETE SET NULL on orders.table_id).

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_categories_cafe') THEN
        ALTER TABLE categories
            ADD CONSTRAINT fk_categories_cafe
            FOREIGN KEY (cafe_id) REFERENCES cafes(slug)
            ON UPDATE CASCADE ON DELETE RESTRICT;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_menu_items_cafe') THEN
        ALTER TABLE menu_items
            ADD CONSTRAINT fk_menu_items_cafe
            FOREIGN KEY (cafe_id) REFERENCES cafes(slug)
            ON UPDATE CASCADE ON DELETE RESTRICT;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_menu_items_category') THEN
        ALTER TABLE menu_items
            ADD CONSTRAINT fk_menu_items_category
            FOREIGN KEY (category_id) REFERENCES categories(id)
            ON DELETE RESTRICT;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_cafe_tables_cafe') THEN
        ALTER TABLE cafe_tables
            ADD CONSTRAINT fk_cafe_tables_cafe
            FOREIGN KEY (cafe_id) REFERENCES cafes(slug)
            ON UPDATE CASCADE ON DELETE RESTRICT;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_orders_cafe') THEN
        ALTER TABLE orders
            ADD CONSTRAINT fk_orders_cafe
            FOREIGN KEY (cafe_id) REFERENCES cafes(slug)
            ON UPDATE CASCADE ON DELETE RESTRICT;
    END IF;
END $$;

ALTER TABLE orders ALTER COLUMN table_id DROP NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_orders_table') THEN
        ALTER TABLE orders
            ADD CONSTRAINT fk_orders_table
            FOREIGN KEY (table_id) REFERENCES cafe_tables(id)
            ON DELETE SET NULL;
    END IF;
END $$;
