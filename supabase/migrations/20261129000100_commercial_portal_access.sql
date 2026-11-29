SET LOCAL search_path TO nexora,pg_catalog;
ALTER TABLE clients ADD COLUMN commercial_portal INTEGER NOT NULL DEFAULT 0 CHECK(commercial_portal IN (0,1));
INSERT INTO schema_migrations(version,applied_at) VALUES(33,now());
