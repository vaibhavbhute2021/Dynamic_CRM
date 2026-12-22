-- script: 005b_phase3_enum.sql
-- Must run and commit before 006_phase3_orders_inventory.sql references 'low_stock'.
ALTER TYPE incident_source ADD VALUE IF NOT EXISTS 'low_stock';
INSERT INTO schema_migrations (filename) VALUES ('005b_phase3_enum.sql') ON CONFLICT DO NOTHING;
