SET search_path TO nexora, public;
ALTER TABLE clients ADD COLUMN service_mode TEXT NOT NULL DEFAULT 'LOGISTICS'
    CHECK (service_mode IN ('LOGISTICS', 'COMMERCIAL'));
INSERT INTO schema_migrations(version,applied_at) VALUES(31,now());
