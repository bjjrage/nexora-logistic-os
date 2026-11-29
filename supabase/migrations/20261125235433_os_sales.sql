SET LOCAL search_path TO nexora,pg_catalog;

CREATE TABLE sales (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL,
 client_id TEXT NOT NULL,
 order_id TEXT UNIQUE,
 origin TEXT NOT NULL CHECK(origin IN ('MANUAL','API')),
 source_ref TEXT NOT NULL,
 buyer_name TEXT NOT NULL,
 buyer_phone TEXT NOT NULL,
 destination TEXT NOT NULL,
 coverage_zone TEXT NOT NULL,
 delivery_date TEXT NOT NULL,
 window_start TEXT,
 window_end TEXT,
 lines_json TEXT NOT NULL,
 freight_pyg INTEGER NOT NULL CHECK(freight_pyg>=0),
 total_pyg BIGINT NOT NULL CHECK(total_pyg>=freight_pyg),
 reservation_minutes INTEGER NOT NULL CHECK(reservation_minutes>0),
 state TEXT NOT NULL CHECK(state IN ('QUOTED','AWAITING_PAYMENT','CONFIRMED','CANCELLED','EXPIRED')),
 payment_state TEXT NOT NULL CHECK(payment_state IN ('PENDING','VERIFIED','REFUND_PENDING')),
 expires_at TEXT,
 confirmation_ref TEXT,
 payment_reference TEXT,
 payment_source TEXT,
 paid_at TEXT,
 payment_actor_id TEXT,
 created_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 FOREIGN KEY(client_id,org_id) REFERENCES clients(id,org_id),
 FOREIGN KEY(order_id,client_id,org_id) REFERENCES inventory_orders(id,client_id,org_id),
 UNIQUE(org_id,client_id,origin,source_ref),
 UNIQUE(org_id,client_id,payment_reference)
);
CREATE INDEX sales_client_updated ON sales(org_id,client_id,updated_at,id);
CREATE INDEX sales_org_updated ON sales(org_id,updated_at,id);
CREATE INDEX sales_expiry ON sales(expires_at,id) WHERE state='AWAITING_PAYMENT';

ALTER TABLE sales ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sales FROM PUBLIC,anon,authenticated,nexora_tracking_worker;
GRANT SELECT,INSERT,UPDATE ON sales TO nexora_runtime;
CREATE POLICY sales_runtime ON sales TO nexora_runtime USING(true) WITH CHECK(true);

CREATE VIEW sales_fulfillment_holds WITH (security_invoker=true) AS SELECT s.org_id,s.order_id,o.shipment_id FROM sales s JOIN inventory_orders o ON o.id=s.order_id AND o.org_id=s.org_id
 WHERE s.state<>'CONFIRMED' OR s.payment_state<>'VERIFIED';
REVOKE ALL ON sales_fulfillment_holds FROM PUBLIC,anon,authenticated,nexora_tracking_worker;
GRANT SELECT ON sales_fulfillment_holds TO nexora_runtime;

CREATE OR REPLACE VIEW client_history WITH (security_invoker=true) AS SELECT c.org_id,c.id AS client_id FROM clients c
 WHERE EXISTS (SELECT 1 FROM billing_documents h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_orders h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM shipments h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_movements h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_receipt_batches h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_units h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_balances h WHERE h.org_id=c.org_id AND h.client_id=c.id AND h.quantity>0)
    OR EXISTS (SELECT 1 FROM merchant_commands h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM sales h WHERE h.org_id=c.org_id AND h.client_id=c.id);

CREATE FUNCTION check_sale_fulfillment() RETURNS trigger
LANGUAGE plpgsql SET search_path = nexora,pg_catalog AS $$
BEGIN
 IF TG_TABLE_NAME='parcels' THEN
   IF EXISTS (SELECT 1 FROM sales_fulfillment_holds h WHERE h.org_id=NEW.org_id AND h.shipment_id=NEW.shipment_id) THEN
     RAISE check_violation USING MESSAGE='SALE_PAYMENT_REQUIRED', CONSTRAINT='sale_payment_required';
   END IF;
 ELSE
   IF EXISTS (SELECT 1 FROM sales_fulfillment_holds h
 JOIN parcels p ON p.shipment_id=h.shipment_id AND p.org_id=h.org_id
 WHERE p.org_id=NEW.org_id AND p.id=NEW.parcel_id) THEN
     RAISE check_violation USING MESSAGE='SALE_PAYMENT_REQUIRED', CONSTRAINT='sale_payment_required';
   END IF;
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION check_sale_fulfillment() FROM PUBLIC,anon,authenticated,nexora_tracking_worker;
GRANT EXECUTE ON FUNCTION check_sale_fulfillment() TO nexora_runtime;
CREATE TRIGGER sales_route_guard BEFORE INSERT OR UPDATE OF active,parcel_id ON route_assignments
FOR EACH ROW WHEN(NEW.active=1) EXECUTE FUNCTION check_sale_fulfillment();
CREATE TRIGGER sales_quad_insert BEFORE INSERT ON quad_parcel_links
FOR EACH ROW EXECUTE FUNCTION check_sale_fulfillment();
CREATE TRIGGER sales_parcel_movement BEFORE UPDATE OF state ON parcels
FOR EACH ROW WHEN(NEW.state IN ('LOADED','IN_TRANSIT','DELIVERED')) EXECUTE FUNCTION check_sale_fulfillment();

INSERT INTO schema_migrations(version,applied_at) VALUES(27,now());
