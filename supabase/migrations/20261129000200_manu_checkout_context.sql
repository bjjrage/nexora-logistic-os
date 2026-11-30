SET LOCAL search_path TO nexora,pg_catalog;
ALTER TABLE manu_threads ADD COLUMN checkout_draft TEXT;
ALTER TABLE manu_threads ADD COLUMN product_sku TEXT;
INSERT INTO schema_migrations(version,applied_at) VALUES(34,now());
