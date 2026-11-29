import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import pg from 'pg';
import { createApp } from '../server/app.ts';
import { hash, passwordHash } from '../server/auth.ts';
import type { Database } from '../server/database.ts';
import { Store } from '../server/db.ts';
import { PostgresStore } from '../server/postgres.ts';

const password = 'NX01-QA-private-2026!';
const commandId = () => randomUUID();

async function fixture(db: Database) {
  const orgId = randomUUID(), foreignOrg = randomUUID();
  const clientId = randomUUID(), neighbor = randomUUID(), foreign = randomUUID();
  const admin = randomUUID(), operator = randomUUID(), customer = randomUUID(), integration = randomUUID();
  const legacyToken = randomBytes(32).toString('hex');
  const checkoutToken = randomBytes(36).toString('base64url');
  for (const id of [orgId, foreignOrg])
    await db.run('INSERT INTO organizations VALUES(?,?,?)', id, 'NX01 QA', 'America/Asuncion');
  for (const [id, org] of [[clientId, orgId], [neighbor, orgId], [foreign, foreignOrg]])
    await db.run('INSERT INTO clients(id,org_id,name) VALUES(?,?,?)', id, org, 'Cliente QA '+id);
  for (const [id, role, enabled] of [[admin,'ADMIN',1], [operator,'OPERATIONS',1], [integration,'OPERATIONS',0]] as const)
    await db.run('INSERT INTO users(id,org_id,username,name,password_hash,role,enabled) VALUES(?,?,?,?,?,?,?)',
      id, orgId, id, 'QA', passwordHash(password), role, enabled);
  await db.run('INSERT INTO customer_accounts(id,org_id,client_id,username,name,password_hash,enabled,created_at) VALUES(?,?,?,?,?,?,1,?)',
    customer, orgId, clientId, customer, 'QA', passwordHash(password), new Date().toISOString());
  await db.run('INSERT INTO customer_sessions VALUES(?,?,?)', hash(legacyToken), customer, '2099-01-01T00:00:00.000Z');
  const product = randomUUID();
  const date = new Date().toISOString();
  for (const [id, tenant, client, sku] of [[product,orgId,clientId,'PROPIO-QA'],[randomUUID(),orgId,neighbor,'VECINO-QA'],[randomUUID(),foreignOrg,foreign,'AJENO-QA']])
    await db.run("INSERT INTO inventory_products(id,org_id,client_id,sku,name,tracking,created_at,updated_at,price_pyg) VALUES(?,?,?,?,?,'QUANTITY',?,?,?)",
      id,tenant,client,sku,sku,date,date,50000);
  await db.run('INSERT INTO merchant_stock VALUES(?,?,?,?,?)', orgId, clientId, product, 9, randomUUID());
  return {orgId, clientId, neighbor, foreign, admin, operator, customer, integration, checkoutToken, legacyToken};
}

async function exercise(t: TestContext, db: Database, ids: Awaited<ReturnType<typeof fixture>>) {
  const server = createApp(db).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); await db.close(); });
  const base = 'http://127.0.0.1:'+(server.address() as {port:number}).port;
  const {orgId,clientId,neighbor,foreign,admin,operator,customer,integration,checkoutToken,legacyToken} = ids;
  const previous = process.env.NEXORA_SALES_CREDENTIALS;
  process.env.NEXORA_SALES_CREDENTIALS = JSON.stringify([{kind:'CHECKOUT',id:integration,orgId,clientId,tokenHash:hash(checkoutToken)}]);
  t.after(() => { if(previous===undefined) delete process.env.NEXORA_SALES_CREDENTIALS; else process.env.NEXORA_SALES_CREDENTIALS=previous; });
  async function request(path: string, expected: number, cookie = '', body?: object, authorization = '') {
    const response = await fetch(base+path, {method:body?'POST':'GET',headers:{
      'Content-Type':'application/json','X-Requested-With':'logistics-os',cookie,authorization
    },body:body && JSON.stringify(body)});
    const raw = await response.text();
    assert.equal(response.status, expected, path+' '+raw);
    return {data:raw.startsWith('{') ? JSON.parse(raw) : raw,cookie:response.headers.get('set-cookie')?.split(';')[0]??''};
  }
  const cookie = 'nexora_customer_session='+legacyToken;
  const session = async () => (await request('/api/customer/session',200,cookie)).data.user;
  const identity = await session();
  assert.equal(identity.serviceMode,'LOGISTICS');
  assert.equal(identity.id,customer);
  assert.equal(identity.clientId,clientId);
  assert.ok((await request('/api/customer/login',200,'',{username:customer,password})).cookie);
  const staff = (await request('/api/login',200,'',{username:admin,password})).cookie;
  const ops = (await request('/api/login',200,'',{username:operator,password})).cookie;
  const change = '/api/clients/'+clientId+'/service-mode';
  await request(change,403,ops,{serviceMode:'COMMERCIAL'});
  await request(change,403,cookie,{serviceMode:'COMMERCIAL'});
  await request('/api/clients/'+foreign+'/service-mode',404,staff,{serviceMode:'COMMERCIAL'});
  await request(change,400,staff,{serviceMode:'invalid'});
  for (const path of ['/api/customer-data/sales','/api/sales','/api/customer-data/transfers','/api/customer-data/merchant/stock.xlsx'])
    await request(path,403,cookie);
  for (const path of ['/api/customer-data/merchant/preview','/api/customer-data/merchant/save','/api/customer-data/transfers/prepare','/api/inventory/catalog/import'])
    await request(path,403,cookie,{});
  await request('/api/customer-data/inventory/products?own=all',403,cookie);
  await request('/api/commerce/catalog',401,'',undefined,'Bearer '+checkoutToken);
  const stock = (await request('/api/customer-data/inventory',200,cookie)).data;
  assert.deepEqual(stock.products.map((row: {sku:string})=>row.sku),['PROPIO-QA']);
  assert.equal(stock.products[0].pricePyg,undefined);
  await request('/api/customer-data/inventory/products?clientId='+neighbor,403,cookie);
  await request('/api/customer-data/inventory/products?clientId='+foreign,403,cookie);
  await request('/api/customer-data/orders/export.csv',200,cookie);

  await request(change,200,staff,{serviceMode:'COMMERCIAL'});
  assert.deepEqual(await session(),{...identity,serviceMode:'COMMERCIAL'});
  const own = (await request('/api/customer-data/inventory/products?own=all',200,cookie)).data;
  assert.equal(own.items[0].ownQuantity,9);
  await request('/api/customer-data/sales',200,cookie);
  await request('/api/customer-data/transfers',200,cookie);
  await request('/api/commerce/catalog',200,'',undefined,'Bearer '+checkoutToken);
  const location = (await request('/api/inventory/locations',201,staff,
    {commandId:commandId(),code:'NX01-DEPOT',name:'Depósito QA',kind:'DEPOT'})).data.id;
  const transfer = randomUUID();
  await db.run("INSERT INTO merchant_transfers(id,org_id,client_id,location_id,creator,manifest,state,created_at,revision) VALUES(?,?,?,?,?,?,'PREPARED',?,?)",
    transfer,orgId,clientId,location,customer,'[]',new Date().toISOString(),randomUUID());
  await request(change,409,staff,{serviceMode:'LOGISTICS'});
  await db.run("UPDATE merchant_transfers SET state='CANCELLED' WHERE org_id=? AND id=?",orgId,transfer);
  const sale = randomUUID(), now = new Date().toISOString();
  await db.run(`INSERT INTO sales(id,org_id,client_id,origin,source_ref,buyer_name,buyer_phone,destination,coverage_zone,
    delivery_date,lines_json,freight_pyg,total_pyg,reservation_minutes,state,payment_state,created_by,created_at,updated_at)
    VALUES(?,?,?,'MANUAL',?,'QA','0999000000','Dirección QA','QA','2026-11-29','[]',0,0,15,'QUOTED','PENDING',?,?,?)`,
    sale,orgId,clientId,sale,admin,now,now);
  await request(change,409,staff,{serviceMode:'LOGISTICS'});
  await request('/api/sales/'+sale+'/cancel',200,staff,{commandId:commandId(),reason:'Resolución QA'});
  const downgrade = {serviceMode:'LOGISTICS',commandId:commandId()};
  await request(change,200,staff,downgrade);
  await request(change,200,staff,downgrade);
  assert.deepEqual(await session(),identity);
  await request('/api/customer-data/sales',403,cookie);
  await request('/api/commerce/catalog',401,'',undefined,'Bearer '+checkoutToken);
  await request('/api/sales',200,staff);
  assert.equal((await db.one('SELECT COUNT(*) AS count FROM audit WHERE org_id=? AND action=? AND entity_id=?',orgId,'client.service_mode',clientId))?.count,2);
}

test('SQLite NX-01 migra una base v30 y verifica la modalidad con una sesión preexistente', async t => {
  const temp = mkdtempSync(join(process.cwd(),'.nx01-test-'));
  const path = join(temp,'qa.sqlite');
  const original = new Store(path);
  const ids = await fixture(original);
  await original.close();
  const v30 = new DatabaseSync(path);
  v30.exec('ALTER TABLE clients DROP COLUMN service_mode; DELETE FROM schema_migrations WHERE version=31;');
  v30.close();
  try {
    await exercise(t,new Store(path),ids);
  } finally {
    t.after(() => rmSync(temp,{recursive:true,force:true}));
  }
});

if (process.env.DATABASE_LOCAL_TEST === 'true' && process.env.DATABASE_URL) {
  test('PostgreSQL NX-01 verifica modalidad, aislamiento y sesión preexistente', async t => {
    const url = new URL(process.env.DATABASE_URL!);
    assert.ok(['127.0.0.1','localhost'].includes(url.hostname) && url.pathname.startsWith('/nexora_test'));
    const db = new PostgresStore(url.toString());
    await db.verify();
    const ids = await fixture(db);
    if (process.env.NX01_VERIFY_PG_UPGRADE === 'true') {
      const adminUrl = new URL(process.env.PG_TEST_ADMIN_URL!);
      assert.ok(['127.0.0.1','localhost'].includes(adminUrl.hostname) && adminUrl.port===url.port);
      adminUrl.pathname=url.pathname;
      const admin = new pg.Client({connectionString:adminUrl.toString()});
      await admin.connect();
      try {
        await admin.query('BEGIN');
        await admin.query("SET LOCAL lock_timeout='5s'");
        await admin.query('ALTER TABLE nexora.clients DROP COLUMN service_mode; DELETE FROM nexora.schema_migrations WHERE version=31');
        const migration = new URL('../supabase/migrations/20261129153000_client_service_mode.sql',import.meta.url);
        await admin.query(readFileSync(migration,'utf8'));
        const saved = await admin.query(`SELECT c.service_mode,a.id,a.client_id,s.token_hash FROM nexora.clients c
          JOIN nexora.customer_accounts a ON a.client_id=c.id AND a.org_id=c.org_id
          JOIN nexora.customer_sessions s ON s.account_id=a.id WHERE a.id=$1`,[ids.customer]);
        assert.deepEqual(saved.rows,[{service_mode:'LOGISTICS',id:ids.customer,client_id:ids.clientId,token_hash:hash(ids.legacyToken)}]);
      } finally {
        await admin.query('ROLLBACK');
        await admin.end();
      }
    }
    await exercise(t,db,ids);
  });
}
