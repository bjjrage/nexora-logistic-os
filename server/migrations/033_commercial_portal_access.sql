ALTER TABLE clients ADD COLUMN commercial_portal INTEGER NOT NULL DEFAULT 0 CHECK(commercial_portal IN (0,1));
