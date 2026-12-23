-- Week 4 Phase 2: Composite index matching SSE stream cursor query (cafe_id, updated_at ASC, id ASC)
CREATE INDEX IF NOT EXISTS idx_orders_cafe_updated_id_asc ON orders (cafe_id, updated_at ASC, id ASC);
