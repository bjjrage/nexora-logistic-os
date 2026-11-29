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
DROP VIEW client_history;
CREATE VIEW client_history AS
 SELECT c.org_id,c.id AS client_id
 FROM clients c
 WHERE EXISTS (SELECT 1 FROM billing_documents h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_orders h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM shipments h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_movements h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_receipt_batches h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_units h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_balances h WHERE h.org_id=c.org_id AND h.client_id=c.id AND h.quantity>0)
    OR EXISTS (SELECT 1 FROM merchant_commands h WHERE h.org_id=c.org_id AND h.client_id=c.id);
