SET LOCAL search_path TO nexora,pg_catalog;

ALTER TABLE inventory_products ADD COLUMN price_pyg INTEGER CHECK(price_pyg BETWEEN 0 AND 1000000000);
ALTER TABLE inventory_products ADD COLUMN variant_group TEXT;
ALTER TABLE inventory_products ADD COLUMN variant TEXT;
ALTER TABLE inventory_products ADD COLUMN description TEXT;
ALTER TABLE inventory_products ADD COLUMN sale_terms TEXT;

CREATE TABLE catalog_changes (
  version BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  previous_sku TEXT,
  operation TEXT NOT NULL CHECK(operation IN ('UPSERT','REMOVE')),
  name TEXT NOT NULL,
  variant_group TEXT,
  variant TEXT,
  description TEXT,
  sale_terms TEXT,
  FOREIGN KEY(client_id,org_id) REFERENCES clients(id,org_id) ON DELETE CASCADE
);
CREATE INDEX catalog_changes_client_version ON catalog_changes(org_id,client_id,version);

INSERT INTO catalog_changes(org_id,client_id,product_id,sku,previous_sku,operation,name,variant_group,variant,description,sale_terms)
SELECT org_id,client_id,id,sku,NULL,CASE WHEN active=1 THEN 'UPSERT' ELSE 'REMOVE' END,
       name,variant_group,variant,description,sale_terms
FROM inventory_products ORDER BY org_id,client_id,id;

ALTER TABLE catalog_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON catalog_changes FROM PUBLIC,anon,authenticated,nexora_tracking_worker;
GRANT SELECT,INSERT ON catalog_changes TO nexora_runtime;
CREATE POLICY catalog_changes_runtime_select ON catalog_changes FOR SELECT TO nexora_runtime USING(true);
CREATE POLICY catalog_changes_runtime_insert ON catalog_changes FOR INSERT TO nexora_runtime WITH CHECK(true);

CREATE FUNCTION record_catalog_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = nexora,pg_catalog
AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    INSERT INTO catalog_changes(org_id,client_id,product_id,sku,previous_sku,operation,name,variant_group,variant,description,sale_terms)
    VALUES (OLD.org_id,OLD.client_id,OLD.id,OLD.sku,NULL,'REMOVE',
          OLD.name,OLD.variant_group,OLD.variant,OLD.description,OLD.sale_terms);
  ELSE
    INSERT INTO catalog_changes(org_id,client_id,product_id,sku,previous_sku,operation,name,variant_group,variant,description,sale_terms)
    VALUES (NEW.org_id,NEW.client_id,NEW.id,NEW.sku,CASE WHEN TG_OP='UPDATE' AND OLD.sku<>NEW.sku THEN OLD.sku END,
          CASE WHEN NEW.active=1 THEN 'UPSERT' ELSE 'REMOVE' END,
          NEW.name,NEW.variant_group,NEW.variant,NEW.description,NEW.sale_terms);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION record_catalog_change() FROM PUBLIC,anon,authenticated,nexora_tracking_worker;
GRANT EXECUTE ON FUNCTION record_catalog_change() TO nexora_runtime;

CREATE TRIGGER catalog_product_created_or_removed AFTER INSERT OR DELETE ON inventory_products
FOR EACH ROW EXECUTE FUNCTION record_catalog_change();
CREATE TRIGGER catalog_product_edited AFTER UPDATE ON inventory_products
FOR EACH ROW WHEN (
  OLD.sku IS DISTINCT FROM NEW.sku
  OR OLD.name IS DISTINCT FROM NEW.name
  OR OLD.tracking IS DISTINCT FROM NEW.tracking
  OR OLD.barcode IS DISTINCT FROM NEW.barcode
  OR OLD.unit IS DISTINCT FROM NEW.unit
  OR OLD.weight_grams IS DISTINCT FROM NEW.weight_grams
  OR OLD.volume_cm3 IS DISTINCT FROM NEW.volume_cm3
  OR OLD.active IS DISTINCT FROM NEW.active
  OR OLD.price_pyg IS DISTINCT FROM NEW.price_pyg
  OR OLD.variant_group IS DISTINCT FROM NEW.variant_group
  OR OLD.variant IS DISTINCT FROM NEW.variant
  OR OLD.description IS DISTINCT FROM NEW.description
  OR OLD.sale_terms IS DISTINCT FROM NEW.sale_terms
) EXECUTE FUNCTION record_catalog_change();

INSERT INTO schema_migrations(version,applied_at) VALUES(26,now());
