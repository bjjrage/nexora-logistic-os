-- Development compatibility only. Run in a transaction before pending migrations.
-- This changes only the known fiscal ledger entry; invoice data and numbering stay intact.
DO $compat$
DECLARE
  versions integer[];
  fiscal_tables text[];
  procurement_count integer;
  has_29 boolean;
  has_30 boolean;
  expected record;
  actual_columns text;
BEGIN
  IF to_regclass('nexora.schema_migrations') IS NULL THEN RETURN; END IF;
  LOCK TABLE nexora.schema_migrations IN EXCLUSIVE MODE;
  SELECT coalesce(array_agg(version ORDER BY version),'{}'::integer[]) INTO versions FROM nexora.schema_migrations;
  SELECT coalesce(array_agg(tablename::text ORDER BY tablename),'{}'::text[]) INTO fiscal_tables
    FROM pg_tables WHERE schemaname='nexora' AND left(tablename,7)='fiscal_';
  SELECT count(*) INTO procurement_count FROM pg_tables WHERE schemaname='nexora' AND left(tablename,12)='procurement_';
  has_29 := 29=ANY(versions);
  has_30 := 30=ANY(versions);
  IF cardinality(fiscal_tables)=0 THEN
    IF has_30 OR (has_29 AND procurement_count=0) OR (procurement_count>0 AND NOT has_29) THEN
      RAISE EXCEPTION 'Migración fiscal 29 ambigua; no se reconciliaron sus versiones.';
    END IF;
    RETURN;
  END IF;
  IF fiscal_tables<>ARRAY['fiscal_invoice_sequences','fiscal_invoices','fiscal_sale_data']::text[] THEN
    RAISE EXCEPTION 'Migración fiscal 29 ambigua: esquema fiscal incompleto.';
  END IF;
  IF has_30 THEN
    IF has_29<>(procurement_count>0) THEN RAISE EXCEPTION 'Migración fiscal 29 ambigua: titular de versión 29 desconocido.'; END IF;
    RETURN;
  END IF;
  IF procurement_count>0 OR versions<>ARRAY[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,29]::integer[] THEN
    RAISE EXCEPTION 'Migración fiscal 29 ambigua: no coincide con el desarrollo legado.';
  END IF;
  FOR expected IN SELECT * FROM (VALUES
    ('fiscal_sale_data','org_id:text,client_id:text,sale_id:text,data:text,recorded_by:text,recorded_at:text'),
    ('fiscal_invoice_sequences','environment:text,issuer_scope:text,document_type:integer,establishment:text,point:text,last_number:integer'),
    ('fiscal_invoices','id:text,org_id:text,client_id:text,sale_id:text,origin:text,created_by:text,issued_by:text,data:text,total:bigint,revision:integer,environment:text,state:text,issuer_scope:text,provider_tenant:text,issuer_data:text,establishment:text,point:text,number:integer,cdc:text,lot_id:text,provider_status:integer,xml:text,pdf:text,issue_date:text,updated_at:text,created_at:text')
  ) AS definition(table_name,column_types) LOOP
    SELECT string_agg(column_name||':'||data_type,',' ORDER BY ordinal_position) INTO actual_columns
      FROM information_schema.columns WHERE table_schema='nexora' AND table_name=expected.table_name;
    IF actual_columns IS DISTINCT FROM expected.column_types THEN
      RAISE EXCEPTION 'Migración fiscal 29 ambigua: estructura fiscal no reconocida.';
    END IF;
  END LOOP;
  IF to_regclass('nexora.sales_fiscal_scope') IS NULL OR to_regclass('nexora.fiscal_invoices_listing') IS NULL THEN
    RAISE EXCEPTION 'Migración fiscal 29 ambigua: faltan índices fiscales.';
  END IF;
  UPDATE nexora.schema_migrations SET version=30 WHERE version=29;
END
$compat$;
