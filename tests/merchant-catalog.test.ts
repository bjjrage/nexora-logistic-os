import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import { createApp } from '../server/app.ts';
import { passwordHash } from '../server/auth.ts';
import type { Database } from '../server/database.ts';
import { Store } from '../server/db.ts';
import { PostgresStore } from '../server/postgres.ts';

const password = 'Catalogo-Sintetico-02!';
const portal = '/api/customer-data';
const merchant = portal + '/merchant';
const stock = (sku: string) => portal + '/inventory/sellable?' + new URLSearchParams({sku});

async function checkCatalog(t: TestContext, database: Database) {
  t.after(() => database.close());
  const orgId = randomUUID(), adminId = randomUUID();
  const suffix = orgId.slice(0, 8);
  await database.run('INSERT INTO organizations(id,name,timezone) VALUES(?,?,?)', orgId, 'Catálogo QA', 'America/Asuncion');
  await database.run('INSERT INTO users(id,org_id,username,name,password_hash,role) VALUES(?,?,?,?,?,?)',
    adminId, orgId, 'qa-admin-' + suffix, 'Operador QA', passwordHash(password), 'ADMIN');

  const server = createApp(database).listen(0, '127.0.0.1');
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;

  async function request(path: string, cookie = '', body?: unknown, status = 200, method = body ? 'POST' : 'GET') {
    const response = await fetch(origin + path, {
      method, headers:{Cookie:cookie,'Content-Type':'application/json','X-Requested-With':'logistics-os'},
      body:body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, path + ': ' + JSON.stringify(data));
    return {data, cookie:response.headers.get('set-cookie')?.split(';')[0] ?? ''};
  }
  const admin = (await request('/api/login', '', { username:'qa-admin-' + suffix, password })).cookie;
  const post = (path: string, body: object, status = 200) => request(path, admin, {commandId:randomUUID(), ...body}, status);
  async function commerce(letter: string) {
    const {data:{id}} = await post('/api/clients', {name:'Comercio ' + letter});
    const username = 'qa-' + letter + '-' + suffix;
    await database.run('UPDATE clients SET service_mode=? WHERE id=?','COMMERCIAL',id);
    await post('/api/customer-access', {clientId:id, name:letter, username, password});
    return {id, cookie:(await request('/api/customer/login', '', {username, password})).cookie};
  }
  const a = await commerce('A'), b = await commerce('B');
  const feed = (clientId: string, after = '0', limit = 50) => '/api/inventory/catalog/changes?' + new URLSearchParams({clientId, after, limit:String(limit)});
  const readFeed = async (clientId: string, after?: string, limit?: number) => (await request(feed(clientId, after, limit), admin)).data;
  const preview = async (cookie: string, rows: object[]) => ({
    rows, commandId:randomUUID(), token:(await request(merchant + '/preview', cookie, {rows})).data.token,
  });
  async function save(cookie: string, rows: object[]) {
    const command = await preview(cookie, rows);
    await request(merchant + '/save', cookie, command);
    return command;
  }
  const product = async (cookie: string, sku: string) => (await request(stock(sku), cookie)).data;

  const rows = [
    {sku:'FARO-NEGRO',name:'Faro negro',catalog:{pricePyg:120000,variantGroup:'Faro',variant:'Negro',description:'Luz regulable',saleTerms:'Garantía de prueba'}},
    {sku:'FARO-AZUL',name:'Faro azul',catalog:{pricePyg:130000,variantGroup:'Faro',variant:'Azul'}},
  ];
  const originalCommand = await save(a.cookie, rows);
  assert.equal((await request(merchant + '/save', a.cookie, originalCommand)).data.count, 2);
  await request(merchant + '/save', b.cookie, originalCommand, 409);
  await save(b.cookie, [{sku:rows[0].sku,name:'Farol B',catalog:{pricePyg:99000}}]);
  await request(merchant + '/preview', a.cookie, {rows:[{sku:'NO-VALIDO', name:'Otro', quantity:10, catalog:{pricePyg:0}}]}, 400);
  await request(merchant + '/preview', a.cookie, {rows:[{sku:'NO-VALIDO', name:'Otro', catalog:{pricePyg:-1}}]}, 400);
  await request(merchant + '/preview', a.cookie, {rows:[{sku:'NO-VALIDO', name:'Otro', catalog:{variantGroup:'Faro'}}]}, 400);

  assert.equal((await product(a.cookie, rows[0].sku)).pricePyg, 120000);
  assert.equal((await product(b.cookie, rows[0].sku)).pricePyg, 99000);
  await request(portal + '/inventory/sellable?sku=FARO-NEGRO&clientId=' + b.id, a.cookie, undefined, 403);
  await request(stock('FARO-AZUL'), b.cookie, undefined, 404);
  await request(feed(a.id), a.cookie, undefined, 403);
  await request(portal + '/inventory/catalog/changes?clientId=' + a.id, a.cookie, undefined, 404);

  const firstPage = await readFeed(a.id, '0', 1);
  assert.equal(firstPage.hasMore, true);
  assert.equal(firstPage.items[0].operation, 'UPSERT');
  assert.deepEqual(firstPage.items[0].document, {
    name:'Faro negro',variantGroup:'Faro',variant:'Negro',description:'Luz regulable',saleTerms:'Garantía de prueba',
  });
  const secondPage = await readFeed(a.id, firstPage.nextAfter, 1);
  assert.equal(secondPage.hasMore, false);
  assert.equal(secondPage.items[0].sku, 'FARO-AZUL');
  assert.deepEqual(await readFeed(a.id, firstPage.nextAfter, 1), secondPage);
  assert.equal((await readFeed(b.id)).items[0].document.name, 'Farol B');

  const black = await product(a.cookie, 'faro-negro');
  await save(a.cookie, [{sku:'FARO-NEGRO',quantity:100}]);
  assert.equal((await product(a.cookie, 'FARO-NEGRO')).sellable, 0);
  assert.deepEqual((await readFeed(a.id, secondPage.nextAfter)).items, []);
  const depot = (await post('/api/inventory/locations', {name:'Central QA',code:'CENTRAL',kind:'DEPOT'}, 201)).data.id;
  const quarantine = (await post('/api/inventory/locations', {name:'Cuarentena QA',code:'QRT',kind:'QUARANTINE'}, 201)).data.id;
  const archived = (await post('/api/inventory/locations', {name:'Ubicación QA',code:'ARCHIVADA'}, 201)).data.id;
  await request('/api/inventory/locations/' + archived, admin, {commandId:randomUUID(),active:false}, 200, 'PATCH');
  await post('/api/inventory/receipts', {clientId:a.id,productId:black.productId,locationId:depot,quantity:13});
  const now = new Date().toISOString();
  // Standalone balance fixtures cover status predicates without creating orders or reservations.
  for (const [location, status, quantity] of [[depot,'RESERVED',5],[quarantine,'QUARANTINE',2],[depot,'VEHICLE',3],[archived,'AVAILABLE',9]] as const) {
    await database.run(`INSERT INTO inventory_balances(id,org_id,client_id,product_id,location_id,status,quantity,updated_at)
      VALUES(?,?,?,?,?,?,?,?)`, randomUUID(), orgId, a.id, black.productId, location, status, quantity, now);
  }
  assert.deepEqual(await product(a.cookie, 'FARO-NEGRO'), {
    productId:black.productId, sku:'FARO-NEGRO', active:true, pricePyg:120000, source:'NEXORA', sellable:13,
  });
  assert.equal((await request('/api/inventory/sellable?sku=FARO-NEGRO&clientId=' + a.id, admin)).data.sellable, 13);
  const serial = (await post('/api/inventory/products', {clientId:a.id,sku:'SERIE',name:'Serial',tracking:'SERIAL'}, 201)).data.id;
  await post('/api/inventory/receipts', {clientId:a.id,productId:serial,locationId:depot,quantity:1,serials:[{serial:'QA-123'}]});
  assert.equal((await product(a.cookie, 'SERIE')).sellable, 1);
  assert.deepEqual((await readFeed(a.id, secondPage.nextAfter)).items.map((item: {sku:string}) => item.sku), ['SERIE']);
  const catalog = () => request(portal + '/inventory/products?q=FARO-NEGRO', a.cookie);
  const listed = (await catalog()).data.items[0];
  assert.deepEqual([listed.pricePyg,listed.variant,listed.ownQuantity,listed.nexoraSellable], [120000,'Negro',100,13]);

  const stale = await preview(a.cookie, [{sku:'FARO-NEGRO',catalog:{pricePyg:121000}}]);
  await save(a.cookie, [{sku:'FARO-NEGRO',catalog:{pricePyg:125000,active:false}}]);
  await request(merchant + '/save', a.cookie, stale, 409);
  assert.equal((await product(a.cookie, 'FARO-NEGRO')).sellable, 0);
  assert.equal((await request(portal + '/inventory/products?q=FARO-NEGRO&active=0', a.cookie)).data.total, 1);
  const inactive = (await readFeed(a.id)).items.at(-1);
  assert.equal(inactive.operation, 'REMOVE');
  assert.equal('document' in inactive, false);
  await save(a.cookie, [{sku:'FARO-NEGRO',catalog:{active:true}}]);
  assert.equal((await product(a.cookie, 'FARO-NEGRO')).sellable, 13);
  await request('/api/inventory/products/' + black.productId, admin, {commandId:randomUUID(),sku:'FARO-GRAFITO'}, 200, 'PATCH');
  const renamed = (await readFeed(a.id)).items.at(-1);
  assert.equal(renamed.previousSku, 'FARO-NEGRO');
  assert.equal(renamed.productId, black.productId);
  assert.equal(renamed.sku, 'FARO-GRAFITO');
  assert(BigInt(renamed.version) > BigInt(inactive.version));
  await request(stock('FARO-NEGRO'), a.cookie, undefined, 404);
  assert.equal((await product(a.cookie, 'FARO-GRAFITO')).pricePyg, 125000);
  assert.equal((await product(a.cookie, 'FARO-GRAFITO')).sellable, 13);
  const blue = await product(a.cookie, 'FARO-AZUL');
  assert.equal((await post('/api/inventory/products/' + blue.productId + '/delete', {expectedSku:'FARO-AZUL'})).data.deleted, true);
  assert.equal((await readFeed(a.id)).items.at(-1).operation, 'REMOVE');

  const beforeRollback = await readFeed(a.id);
  await assert.rejects(database.transaction(async () => {
    await database.run('UPDATE inventory_products SET name=? WHERE id=?', 'Cambio revertido', black.productId);
    throw Error('ROLLBACK_QA');
  }), /ROLLBACK_QA/);
  assert.deepEqual(await readFeed(a.id), beforeRollback);
  assert.equal(Number((await database.one('SELECT COUNT(*) AS n FROM inventory_orders WHERE org_id=?',orgId))?.n), 0);
  assert.equal(Number((await database.one('SELECT COUNT(*) AS n FROM merchant_transfers WHERE org_id=?',orgId))?.n), 0);
}

test('NX-02: catálogo, stock vendible y cambios RAG con dos comercios', async t => {
  await checkCatalog(t, new Store(':memory:'));
});

if (process.env.NX02_TEST_POSTGRES === 'true') {
  test('NX-02: mismo contrato con el rol de ejecución de PostgreSQL aislado', async t => {
    const url = new URL(process.env.DATABASE_URL ?? '');
    assert(['127.0.0.1','localhost'].includes(url.hostname) && url.pathname === '/nexora_test');
    assert.equal(url.username, 'nexora_runtime');
    const store = new PostgresStore(url.toString());
    await store.verify();
    await checkCatalog(t, store);
  });
}
