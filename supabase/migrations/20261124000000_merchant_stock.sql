SET LOCAL search_path TO nexora,pg_catalog;
CREATE TABLE merchant_stock (
  org_id TEXT NOT NULL, client_id TEXT NOT NULL, product_id TEXT PRIMARY KEY,
  quantity INTEGER NOT NULL CHECK (quantity >= 0), revision TEXT NOT NULL,
  FOREIGN KEY (product_id,client_id,org_id) REFERENCES inventory_products(id,client_id,org_id)
);
CREATE TABLE merchant_commands (
  org_id TEXT NOT NULL, client_id TEXT NOT NULL, actor_id TEXT NOT NULL,
  command_id TEXT NOT NULL, digest TEXT NOT NULL, changes_json TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (org_id,client_id,actor_id,command_id)
);
CREATE INDEX merchant_stock_client ON merchant_stock(org_id,client_id,quantity);
ALTER TABLE merchant_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON merchant_stock,merchant_commands FROM PUBLIC,anon,authenticated,nexora_tracking_worker,nexora_runtime;
GRANT SELECT,INSERT,UPDATE,DELETE ON merchant_stock TO nexora_runtime;
CREATE POLICY runtime_stock ON merchant_stock TO nexora_runtime USING (true) WITH CHECK (true);
GRANT SELECT,INSERT ON merchant_commands TO nexora_runtime;
CREATE POLICY runtime_read ON merchant_commands FOR SELECT TO nexora_runtime USING (true);
CREATE POLICY runtime_insert ON merchant_commands FOR INSERT TO nexora_runtime WITH CHECK (true);
INSERT INTO schema_migrations(version,applied_at) VALUES(24,now());
CREATE OR REPLACE VIEW client_history WITH (security_invoker=true) AS
 SELECT c.org_id,c.id AS client_id
 FROM clients c
 WHERE EXISTS (SELECT 1 FROM billing_documents h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_orders h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM shipments h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_movements h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_receipt_batches h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_units h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_balances h WHERE h.org_id=c.org_id AND h.client_id=c.id AND h.quantity>0)
    OR EXISTS (SELECT 1 FROM public.portal_companies p JOIN public.portal_shipping_requests r ON r.company_id=p.id WHERE p.os_org_id=c.org_id AND p.os_client_id=c.id)
    OR EXISTS (SELECT 1 FROM merchant_commands h WHERE h.org_id=c.org_id AND h.client_id=c.id);
