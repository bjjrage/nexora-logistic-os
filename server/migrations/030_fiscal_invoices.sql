CREATE UNIQUE INDEX sales_fiscal_scope ON sales(org_id,client_id,id);
CREATE TABLE fiscal_sale_data (
 org_id TEXT NOT NULL, client_id TEXT NOT NULL, sale_id TEXT NOT NULL,
 data TEXT NOT NULL, recorded_by TEXT NOT NULL, recorded_at TEXT NOT NULL,
 PRIMARY KEY(org_id,sale_id),
 FOREIGN KEY(org_id,client_id,sale_id) REFERENCES sales(org_id,client_id,id)
);
CREATE TABLE fiscal_invoice_sequences (
 environment TEXT NOT NULL CHECK(environment='DEVELOPMENT'),
 issuer_scope TEXT NOT NULL, document_type INTEGER NOT NULL CHECK(document_type=1),
 establishment TEXT NOT NULL, point TEXT NOT NULL,
 last_number INTEGER NOT NULL CHECK(last_number BETWEEN 1 AND 9999999),
 PRIMARY KEY(environment,issuer_scope,document_type,establishment,point)
);
CREATE TABLE fiscal_invoices (
 id TEXT NOT NULL, org_id TEXT NOT NULL REFERENCES organizations(id), client_id TEXT,
 sale_id TEXT, origin TEXT NOT NULL CHECK(origin IN ('MANUAL','PANEL_SALE','INTERNAL_SALE')),
 created_by TEXT NOT NULL, issued_by TEXT, data TEXT NOT NULL, total BIGINT NOT NULL CHECK(total > 0),
 revision INTEGER NOT NULL DEFAULT 1, environment TEXT NOT NULL DEFAULT 'DEVELOPMENT' CHECK(environment='DEVELOPMENT'),
 state TEXT NOT NULL DEFAULT 'DRAFT' CHECK(state IN ('DRAFT','SUBMITTING','UNCERTAIN','GENERATED','REJECTED')),
 issuer_scope TEXT, provider_tenant TEXT, issuer_data TEXT, establishment TEXT, point TEXT,
 number INTEGER CHECK(number BETWEEN 1 AND 9999999), cdc TEXT, lot_id TEXT, provider_status INTEGER,
 xml TEXT, pdf TEXT, issue_date TEXT, updated_at TEXT NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY(org_id,id),
 UNIQUE (org_id,sale_id),
 UNIQUE (environment,issuer_scope,establishment,point,number),
 FOREIGN KEY(client_id,org_id) REFERENCES clients(id,org_id),
 FOREIGN KEY(org_id,client_id,sale_id) REFERENCES sales(org_id,client_id,id),
 CHECK((sale_id IS NULL AND origin='MANUAL') OR (sale_id IS NOT NULL AND client_id IS NOT NULL AND origin<>'MANUAL'))
);
CREATE INDEX fiscal_invoices_listing ON fiscal_invoices(org_id,created_at DESC,id);
