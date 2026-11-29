import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const configured=Boolean(process.env.PG_TEST_ADMIN_URL);
const fiscalSql=readFileSync(new URL('../supabase/migrations/20261128015434_fiscal_invoices.sql',import.meta.url),'utf8');
const procurementSql=readFileSync(new URL('../supabase/migrations/20261127012447_nx_procurement.sql',import.meta.url),'utf8');
const compatibilitySql=readFileSync(new URL('../scripts/sql/reconcile-legacy-fiscal-29.sql',import.meta.url),'utf8');
const fiscalFile='20261128015434_fiscal_invoices.sql';
const timestamp='2026-11-28T00:00:00.000Z';

async function fixture(t:TestContext, kind:'main'|'fiscal') {
  const url=new URL(process.env.PG_TEST_ADMIN_URL??'');
  if (!['127.0.0.1','localhost'].includes(url.hostname) || url.pathname!=='/nexora_test') {
    throw new Error('Migration upgrade tests require the isolated local nexora_test database.');
  }
  const schema='nexora_test_upgrade_'+randomBytes(8).toString('hex');
  const db=new pg.Client({connectionString:url.toString()});await db.connect();
  t.after(async()=>{try{await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);}finally{await db.end();}});
  const scoped=(sql:string)=>sql.replace(/\bnexora\b/g,schema);
  const transaction=async(work:()=>Promise<void>)=>{
    await db.query('BEGIN');try {await work();await db.query('COMMIT');}
    catch(error){await db.query('ROLLBACK');throw error;}
  };
  await transaction(async()=>{
    await db.query(`CREATE SCHEMA ${schema};SET LOCAL search_path TO ${schema},pg_catalog;
      CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TIMESTAMPTZ NOT NULL);
      CREATE TABLE organizations(id TEXT PRIMARY KEY);
      CREATE TABLE clients(id TEXT NOT NULL,org_id TEXT NOT NULL,PRIMARY KEY(id,org_id));
      CREATE TABLE sales(id TEXT NOT NULL,org_id TEXT NOT NULL,client_id TEXT NOT NULL);
      CREATE TABLE test_migrations(version TEXT PRIMARY KEY);
      INSERT INTO organizations VALUES('qa-org');`);
    await db.query(`INSERT INTO ${schema}.schema_migrations SELECT generate_series(1,$1::integer),$2::timestamptz`,[kind==='main'?23:27,timestamp]);
    await db.query(scoped(kind==='main'?procurementSql:fiscalSql.replace('VALUES(30,now())','VALUES(29,now())')));
    if(kind==='main') {
      await db.query(`INSERT INTO ${schema}.procurement_parties(org_id,id,name,kind,active,created_at) VALUES('qa-org','qa-supplier','Proveedor preservado','SUPPLIER',1,$1)`,[timestamp]);
    } else {
      await db.query(`INSERT INTO ${schema}.test_migrations VALUES($1)`,[fiscalFile]);
      await db.query(`INSERT INTO ${schema}.fiscal_invoices(id,org_id,origin,created_by,data,total,state,issuer_scope,establishment,point,number,cdc,lot_id,provider_status,xml,pdf,updated_at,created_at)
        VALUES('qa-invoice','qa-org','MANUAL','qa','{}',11000,'GENERATED','qa-issuer','001','001',2,$1,'1',-1,$2,$3,$4,$4)`,
        ['1'.repeat(44),'<rDE><DE Id="'+'1'.repeat(44)+'"/></rDE>',Buffer.from('%PDF-1.4\nfixture').toString('base64'),timestamp]);
      await db.query(`INSERT INTO ${schema}.fiscal_invoice_sequences VALUES('DEVELOPMENT','qa-issuer',1,'001','001',2)`);
    }
  });
  const rows=async(table:string)=>(await db.query(`SELECT * FROM ${schema}.${table}`)).rows;
  const versions=async()=>(await db.query(`SELECT version FROM ${schema}.schema_migrations ORDER BY version`)).rows.map(row=>row.version);
  const repair=()=>db.query(scoped(compatibilitySql));
  return {db,schema,scoped,transaction,rows,versions,repair};
}

test('PG keeps main procurement 29 and applies fiscal 30 without a version collision',{skip:!configured},async t=>{
  const f=await fixture(t,'main');
  const parties=await f.rows('procurement_parties'), before=await f.versions();
  await f.transaction(async()=>{await f.repair();});
  assert.deepEqual(await f.versions(),before);
  await f.transaction(async()=>{await f.db.query(f.scoped(fiscalSql));});
  assert.deepEqual(await f.rows('procurement_parties'),parties);
  assert.deepEqual(await f.rows('fiscal_invoices'),[]);
  assert.deepEqual(await f.versions(),[...before,30]);
});

test('PG reconciles the already-applied fiscal filename and preserves documents and numbering',{skip:!configured},async t=>{
  const f=await fixture(t,'fiscal');
  const invoice=await f.rows('fiscal_invoices'), sequence=await f.rows('fiscal_invoice_sequences');
  const filenames=await f.rows('test_migrations');
  await f.transaction(async()=>{
    await f.repair();
    await f.db.query(f.scoped(procurementSql));
  });
  assert.deepEqual(await f.versions(),[...Array.from({length:27},(_,i)=>i+1),29,30]);
  assert.deepEqual(await f.rows('fiscal_invoices'),invoice);
  assert.deepEqual(await f.rows('fiscal_invoice_sequences'),sequence);
  assert.deepEqual(await f.rows('test_migrations'),filenames);
  assert.deepEqual(await f.rows('procurement_parties'),[]);
  await f.transaction(async()=>{await f.repair();});
  assert.deepEqual(await f.rows('fiscal_invoices'),invoice);
});

test('PG refuses ambiguous ownership and unrecognized fiscal columns without changing history',{skip:!configured},async t=>{
  const f=await fixture(t,'fiscal');
  const before=await f.versions(), invoice=await f.rows('fiscal_invoices');
  await f.db.query(`CREATE TABLE ${f.schema}.procurement_unknown(id TEXT)`);
  await assert.rejects(f.transaction(async()=>{await f.repair();}),/fiscal 29 ambigua/);
  assert.deepEqual(await f.versions(),before);
  await f.db.query(`DROP TABLE ${f.schema}.procurement_unknown; ALTER TABLE ${f.schema}.fiscal_invoices ADD COLUMN unexpected TEXT`);
  await assert.rejects(f.transaction(async()=>{await f.repair();}),/fiscal 29 ambigua/);
  assert.deepEqual(await f.versions(),before);
  assert.deepEqual((await f.rows('fiscal_invoices')).map(({unexpected,...row})=>row),invoice);
});

test('PG rolls back fiscal ledger reconciliation if the following procurement migration fails',{skip:!configured},async t=>{
  const f=await fixture(t,'fiscal');
  const before=await f.versions(), invoice=await f.rows('fiscal_invoices');
  await f.db.query(`CREATE INDEX procurement_parties_name ON ${f.schema}.organizations(id)`);
  await assert.rejects(f.transaction(async()=>{
    await f.repair();
    await f.db.query(f.scoped(procurementSql));
  }),/already exists/);
  assert.deepEqual(await f.versions(),before);
  assert.deepEqual(await f.rows('fiscal_invoices'),invoice);
  assert.equal((await f.db.query('SELECT to_regclass($1) AS name',[f.schema+'.procurement_parties'])).rows[0].name,null);
});
