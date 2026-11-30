import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/db.ts';

const migrationRoot=new URL('../server/migrations/',import.meta.url);
const sql=(file:string)=>readFileSync(new URL(file,migrationRoot),'utf8');
const appliedAt='2026-11-28T00:00:00.000Z';
const cdc='1'.repeat(44), xml='<rDE><DE Id="'+cdc+'"/></rDE>', pdf=Buffer.from('%PDF-1.4\nfixture').toString('base64');

function fixture(t:TestContext, kind:'main'|'fiscal') {
  const directory=mkdtempSync(join(tmpdir(),'nexora-upgrade-'));
  const closeBeforeCleanup: Array<() => void | Promise<void>> = [];
  t.after(async()=>{
    for (const close of closeBeforeCleanup) await close();
    rmSync(directory,{recursive:true,force:true});
  });
  const path=join(directory,'db.sqlite'), db=new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys=ON');
  db.exec(readFileSync(new URL('../server/schema.sql',import.meta.url),'utf8'));
  db.prepare('INSERT INTO schema_migrations VALUES(1,?)').run(appliedAt);
  for(const file of readdirSync(migrationRoot).filter(file=>/^\d{3}_.*\.sql$/.test(file)).sort()) {
    const version=Number(file.slice(0,3));
    if (version<2 || version>(kind==='main'?23:27)) continue;
    db.exec(sql(file));
    db.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(version,appliedAt);
  }
  db.exec(sql(kind==='main'?'029_procurement.sql':'030_fiscal_invoices.sql'));
  db.prepare('INSERT INTO schema_migrations VALUES(29,?)').run(appliedAt);
  db.prepare('INSERT INTO organizations VALUES(?,?,?)').run('qa-org','QA','America/Asuncion');
  if (kind==='main') {
    db.prepare('INSERT INTO procurement_parties(org_id,id,name,kind,active,created_at) VALUES(?,?,?,?,?,?)')
      .run('qa-org','qa-supplier','Proveedor preservado','SUPPLIER',1,appliedAt);
  } else {
    db.prepare(`INSERT INTO fiscal_invoices(id,org_id,origin,created_by,data,total,state,issuer_scope,establishment,point,number,cdc,lot_id,provider_status,xml,pdf,updated_at,created_at)
      VALUES(?,?,'MANUAL','qa','{}',11000,'GENERATED','qa-issuer','001','001',2,?,'1',-1,?,?,?,?)`)
      .run('qa-invoice','qa-org',cdc,xml,pdf,appliedAt,appliedAt);
    db.exec("INSERT INTO fiscal_invoice_sequences VALUES('DEVELOPMENT','qa-issuer',1,'001','001',2)");
  }
  return {path,db,closeBeforeCleanup};
}

test('SQLite upgrades deployed main 29 without losing procurement records',async t=>{
  const {path,db,closeBeforeCleanup}=fixture(t,'main');
  const before=db.prepare('SELECT * FROM procurement_parties').all();db.close();
  const upgraded=new Store(path);closeBeforeCleanup.push(()=>upgraded.close());
  assert.deepEqual(await upgraded.all('SELECT * FROM procurement_parties'),before);
  assert.deepEqual((await upgraded.all('SELECT version FROM schema_migrations ORDER BY version')).map(row=>row.version),[...Array.from({length:27},(_,i)=>i+1),29,30,31,32,33,34]);
  assert.deepEqual(await upgraded.all('SELECT * FROM fiscal_invoices'),[]);
  assert.deepEqual(await upgraded.all('PRAGMA foreign_key_check'),[]);
});

test('SQLite upgrades fiscal development 29 and preserves CDC, files and sequence across reopen',async t=>{
  const {path,db,closeBeforeCleanup}=fixture(t,'fiscal');
  const invoice=db.prepare('SELECT * FROM fiscal_invoices').all();
  const sequence=db.prepare('SELECT * FROM fiscal_invoice_sequences').all();db.close();
  const upgraded=new Store(path);
  assert.deepEqual(await upgraded.all('SELECT * FROM fiscal_invoices'),invoice);
  assert.deepEqual(await upgraded.all('SELECT * FROM fiscal_invoice_sequences'),sequence);
  assert.equal((await upgraded.one('SELECT applied_at FROM schema_migrations WHERE version=30'))?.applied_at,appliedAt);
  assert.deepEqual(await upgraded.all('SELECT * FROM procurement_parties'),[]);
  await upgraded.close();
  const reopened=new Store(path);closeBeforeCleanup.push(()=>reopened.close());
  assert.deepEqual(await reopened.all('SELECT * FROM fiscal_invoices'),invoice);
  assert.deepEqual(await reopened.all('SELECT * FROM fiscal_invoice_sequences'),sequence);
  assert.deepEqual(await reopened.all('PRAGMA foreign_key_check'),[]);
});

test('SQLite refuses ambiguous fiscal version ownership without changing the ledger or files', t=>{
  const {path,db,closeBeforeCleanup}=fixture(t,'fiscal');
  db.exec('CREATE TABLE procurement_unknown(id TEXT)');
  const versions=db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
  const invoice=db.prepare('SELECT * FROM fiscal_invoices').all();db.close();
  assert.throws(()=>new Store(path),/fiscal 29 ambigua/);
  const unchanged=new DatabaseSync(path);closeBeforeCleanup.push(()=>unchanged.close());
  assert.deepEqual(unchanged.prepare('SELECT * FROM schema_migrations ORDER BY version').all(),versions);
  assert.deepEqual(unchanged.prepare('SELECT * FROM fiscal_invoices').all(),invoice);
});

test('SQLite refuses an unrecognized fiscal schema and rolls back a later upgrade failure', t=>{
  const {path,db}=fixture(t,'fiscal');
  // The legacy owner is recognizable, but a conflicting index makes procurement fail later.
  db.exec('CREATE INDEX procurement_parties_name ON organizations(name)');
  const versions=db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
  const invoice=db.prepare('SELECT * FROM fiscal_invoices').all();db.close();
  assert.throws(()=>new Store(path),/already exists/);
  const unchanged=new DatabaseSync(path);
  assert.deepEqual(unchanged.prepare('SELECT * FROM schema_migrations ORDER BY version').all(),versions);
  assert.deepEqual(unchanged.prepare('SELECT * FROM fiscal_invoices').all(),invoice);
  assert.equal(unchanged.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='procurement_parties'").get(),undefined);
  unchanged.exec('DROP INDEX procurement_parties_name; ALTER TABLE fiscal_invoices ADD COLUMN unexpected TEXT');
  unchanged.close();
  assert.throws(()=>new Store(path),/fiscal 29 ambigua/);
});
