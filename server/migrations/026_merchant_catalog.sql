ALTER TABLE inventory_products ADD COLUMN price_pyg INTEGER CHECK(price_pyg BETWEEN 0 AND 1000000000);
ALTER TABLE inventory_products ADD COLUMN variant_group TEXT;
ALTER TABLE inventory_products ADD COLUMN variant TEXT;
ALTER TABLE inventory_products ADD COLUMN description TEXT;
ALTER TABLE inventory_products ADD COLUMN sale_terms TEXT;

CREATE TABLE catalog_changes (
  version INTEGER PRIMARY KEY AUTOINCREMENT,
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

CREATE TRIGGER catalog_product_created AFTER INSERT ON inventory_products
BEGIN
  INSERT INTO catalog_changes(org_id,client_id,product_id,sku,previous_sku,operation,name,variant_group,variant,description,sale_terms)
  VALUES (NEW.org_id,NEW.client_id,NEW.id,NEW.sku,NULL,
          CASE WHEN NEW.active=1 THEN 'UPSERT' ELSE 'REMOVE' END,
          NEW.name,NEW.variant_group,NEW.variant,NEW.description,NEW.sale_terms);
END;

CREATE TRIGGER catalog_product_edited AFTER UPDATE ON inventory_products
WHEN OLD.sku IS NOT NEW.sku
  OR OLD.name IS NOT NEW.name
  OR OLD.tracking IS NOT NEW.tracking
  OR OLD.barcode IS NOT NEW.barcode
  OR OLD.unit IS NOT NEW.unit
  OR OLD.weight_grams IS NOT NEW.weight_grams
  OR OLD.volume_cm3 IS NOT NEW.volume_cm3
  OR OLD.active IS NOT NEW.active
  OR OLD.price_pyg IS NOT NEW.price_pyg
  OR OLD.variant_group IS NOT NEW.variant_group
  OR OLD.variant IS NOT NEW.variant
  OR OLD.description IS NOT NEW.description
  OR OLD.sale_terms IS NOT NEW.sale_terms
BEGIN
  INSERT INTO catalog_changes(org_id,client_id,product_id,sku,previous_sku,operation,name,variant_group,variant,description,sale_terms)
  VALUES (NEW.org_id,NEW.client_id,NEW.id,NEW.sku,CASE WHEN OLD.sku<>NEW.sku THEN OLD.sku END,
          CASE WHEN NEW.active=1 THEN 'UPSERT' ELSE 'REMOVE' END,
          NEW.name,NEW.variant_group,NEW.variant,NEW.description,NEW.sale_terms);
END;

CREATE TRIGGER catalog_product_removed AFTER DELETE ON inventory_products
BEGIN
  INSERT INTO catalog_changes(org_id,client_id,product_id,sku,previous_sku,operation,name,variant_group,variant,description,sale_terms)
  VALUES (OLD.org_id,OLD.client_id,OLD.id,OLD.sku,NULL,'REMOVE',
          OLD.name,OLD.variant_group,OLD.variant,OLD.description,OLD.sale_terms);
END;
