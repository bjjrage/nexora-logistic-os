SET LOCAL search_path TO nexora,pg_catalog;

-- Keep portal requests and fiscal documents protected after the sales rollout.
-- This supplements the application schema versions; it introduces no new tables.
CREATE OR REPLACE VIEW client_history WITH (security_invoker=true) AS
 SELECT c.org_id,c.id AS client_id FROM clients c
 WHERE EXISTS (SELECT 1 FROM billing_documents h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_orders h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM shipments h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_movements h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_receipt_batches h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_units h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM inventory_balances h WHERE h.org_id=c.org_id AND h.client_id=c.id AND h.quantity>0)
    OR EXISTS (SELECT 1 FROM public.portal_companies p JOIN public.portal_shipping_requests r ON r.company_id=p.id WHERE p.os_org_id=c.org_id AND p.os_client_id=c.id)
    OR EXISTS (SELECT 1 FROM merchant_commands h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM sales h WHERE h.org_id=c.org_id AND h.client_id=c.id)
    OR EXISTS (SELECT 1 FROM fiscal_invoices h WHERE h.org_id=c.org_id AND h.client_id=c.id);
