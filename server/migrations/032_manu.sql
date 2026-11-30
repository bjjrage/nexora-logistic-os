CREATE TABLE manu_settings (
 org_id TEXT NOT NULL, client_id TEXT NOT NULL REFERENCES clients(id),
 name TEXT NOT NULL DEFAULT 'MANU', business TEXT NOT NULL DEFAULT '', tone TEXT NOT NULL DEFAULT '',
 instructions TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)),
 monthly_cents INTEGER NOT NULL DEFAULT 0 CHECK(monthly_cents BETWEEN 0 AND 100000),
 revision INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(org_id,client_id)
);
CREATE TABLE manu_links (
 digest TEXT PRIMARY KEY, org_id TEXT NOT NULL, client_id TEXT NOT NULL, integration_id TEXT NOT NULL,
 sku TEXT NOT NULL, thread_id TEXT, expires_at TEXT NOT NULL,
 FOREIGN KEY(org_id,client_id) REFERENCES manu_settings(org_id,client_id)
);
CREATE TABLE manu_threads (
 org_id TEXT NOT NULL, client_id TEXT NOT NULL, id TEXT NOT NULL,
 human INTEGER NOT NULL DEFAULT 0 CHECK(human IN (0,1)), revision INTEGER NOT NULL DEFAULT 0,
 quote_id TEXT REFERENCES sales(id), updated_at TEXT NOT NULL,
 PRIMARY KEY(org_id,client_id,id), FOREIGN KEY(org_id,client_id) REFERENCES manu_settings(org_id,client_id)
);
CREATE TABLE manu_messages (
 org_id TEXT NOT NULL, client_id TEXT NOT NULL, thread_id TEXT NOT NULL, id TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('user','assistant','human')), content TEXT NOT NULL,
 created_at TEXT NOT NULL, revision INTEGER NOT NULL,
 PRIMARY KEY(org_id,client_id,thread_id,id,role),
 FOREIGN KEY(org_id,client_id,thread_id) REFERENCES manu_threads(org_id,client_id,id)
);
CREATE INDEX manu_message_history ON manu_messages(org_id,client_id,thread_id,revision);
CREATE TABLE manu_usage (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, client_id TEXT NOT NULL, month TEXT NOT NULL,
 reserved_nanos BIGINT NOT NULL, charged_nanos BIGINT, input_tokens INTEGER, output_tokens INTEGER,
 FOREIGN KEY(org_id,client_id) REFERENCES manu_settings(org_id,client_id)
);
CREATE INDEX manu_usage_scope ON manu_usage(org_id,client_id,month);
