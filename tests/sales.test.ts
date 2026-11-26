import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test,{type TestContext} from 'node:test';
import type {Actor} from '../server/auth.ts';
import type {Database} from '../server/database.ts';
import {Store} from '../server/db.ts';
import {Logistics} from '../server/domain.ts';
import {Inventory} from '../server/inventory.ts';
import {MerchantStock} from '../server/merchant-stock.ts';
import {PostgresStore} from '../server/postgres.ts';
import {ReservedDispatch} from '../server/reserved-dispatch.ts';
import {Sales} from '../server/sales.ts';

const command = () => ({commandId:randomUUID()});
async function exercise(t:TestContext,store:Database) {
  t.after(()=>store.close());
  const orgId=randomUUID(), adminId=randomUUID();
  const actor:Actor={id:adminId,orgId,role:'ADMIN',name:'QA',driverId:null};
  await store.run('INSERT INTO organizations(id,name,timezone) VALUES(?,?,?)',orgId,'NX-03 QA','America/Asuncion');
  await store.run('INSERT INTO users(id,org_id,username,name,password_hash,role) VALUES(?,?,?,?,?,?)',adminId,orgId,'sales-qa-'+adminId,'QA','unused','ADMIN');
  const domain=new Logistics(store), inventory=new Inventory(store), merchant=new MerchantStock(store), dispatch=new ReservedDispatch(store);
  const a=await domain.createClient(actor,{...command(),name:'Comercio A'});
  const b=await domain.createClient(actor,{...command(),name:'Comercio B'});
  const customerId=randomUUID();
  await store.run('INSERT INTO customer_accounts(id,org_id,client_id,username,name,password_hash,enabled,created_at) VALUES(?,?,?,?,?,?,1,?)',
    customerId,orgId,a.id,'commerce-'+customerId,'QA','unused',new Date().toISOString());
  const customer:Actor={id:customerId,orgId,role:'CUSTOMER',clientId:a.id,name:'QA',driverId:null};
  let current = new Date('2026-11-25T12:00:00Z');
  const sales=new Sales(store,()=>current);
  const date='2026-11-25';
  const depot=await inventory.createLocation(actor,{...command(),code:'CENTRAL',name:'Central',kind:'DEPOT'});
  async function save(rows:object[]) {
    const preview=await merchant.preview(customer,{rows});
    await merchant.save(customer,{...command(),rows,token:preview.token});
  }
  await save([{sku:'FARO',name:'Faro',catalog:{pricePyg:100000}},{sku:'PROPIO',name:'Solo propio',catalog:{pricePyg:50000}},
    {sku:'INACTIVO',name:'Inactivo',catalog:{pricePyg:50000,active:false}}]);
  await save([{sku:'FARO',quantity:100},{sku:'PROPIO',quantity:50}]);
  const faro=await inventory.sellableStock(customer,{sku:'FARO'});
  await inventory.receive(actor,{...command(),clientId:a.id,productId:faro.productId,locationId:depot.id,quantity:1});
  const quoteBody=(sku='FARO')=>({...command(),origin:'API',sourceRef:randomUUID(),clientId:a.id,
    buyerName:'Comprador QA',buyerPhone:'0999000000',destination:'Dirección QA',coverageZone:'Zona QA',
    coverageConfirmed:true,deliveryDate:date,freightPyg:15000,reservationMinutes:10,lines:[{sku,quantity:1}]});
  const confirmation=(totalPyg:number)=>({...command(),accepted:true,confirmationRef:'Aceptación QA',totalPyg});
  await assert.rejects(sales.quote(actor,{...quoteBody(),coverageConfirmed:false}));
  await assert.rejects(sales.quote(actor,{...quoteBody(),reservationMinutes:undefined}));
  await assert.rejects(sales.quote(customer,quoteBody()),{code:'FORBIDDEN'});
  await assert.rejects(sales.quote(actor,quoteBody('INACTIVO')),{code:'INVALID_TRANSITION'});
  await assert.rejects(sales.quote(actor,{...quoteBody(),clientId:b.id}),{code:'NOT_FOUND'});
  const onlyOwn=await sales.quote(actor,quoteBody('PROPIO'));
  await assert.rejects(sales.confirm(actor,onlyOwn.id,confirmation(onlyOwn.totalPyg)),{code:'INSUFFICIENT_STOCK'});
  assert.equal((await sales.get(actor,onlyOwn.id)).orderId,null);

  const quoteA=quoteBody();
  const first=await sales.quote(actor,quoteA);
  assert.equal((await sales.quote(actor,quoteA)).id,first.id);
  const second=await sales.quote(actor,quoteBody());
  assert.equal(first.totalPyg,115000);
  const results=await Promise.allSettled([first,second].map(sale=>sales.confirm(actor,sale.id,confirmation(sale.totalPyg))));
  const wins=results.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
  assert.equal(wins.length,1);
  const loser=results.find(result=>result.status==='rejected');
  assert.equal(loser?.reason.code,'INSUFFICIENT_STOCK');
  const sale=wins[0];
  assert.equal((await sales.confirm(actor,sale.id,confirmation(sale.totalPyg))).orderId,sale.orderId);
  assert.equal(Number((await store.one('SELECT COUNT(*) AS n FROM inventory_orders WHERE org_id=?',orgId))!.n),1);
  assert.equal((await inventory.sellableStock(customer,{sku:'FARO'})).sellable,0);
  assert.equal((await dispatch.queue(actor,date)).orders.some(item=>item.id===sale.orderId),false);
  const order=await inventory.order(actor,sale.orderId);
  await assert.rejects(store.transaction(async()=>{
    await store.run("UPDATE parcels SET state='LOADED' WHERE id=? AND org_id=?",order.parcels[0].id,orgId);
  }), {code:'INVALID_TRANSITION'});
  await assert.rejects(inventory.unreserveOrder(actor,sale.orderId,command()),{code:'INVALID_TRANSITION'});
  await assert.rejects(sales.get({...customer,clientId:b.id},sale.id),{code:'NOT_FOUND'});
  await assert.rejects(sales.get({...actor,orgId:randomUUID()},sale.id),{code:'NOT_FOUND'});
  assert.equal((await sales.list({...customer,clientId:b.id},{})).items.length,0);
  assert.equal('paymentReference' in await sales.get(customer,sale.id),false);

  const payment={...command(),reference:'REF-QA-1',source:'Extracto QA',amountPyg:115000};
  await assert.rejects(sales.verifyPayment(customer,sale.id,payment),{code:'FORBIDDEN'});
  await assert.rejects(sales.verifyPayment(actor,sale.id,{...payment,amountPyg:100000}),{code:'VALIDATION_ERROR'});
  assert.equal((await sales.verifyPayment(actor,sale.id,payment)).paymentState,'VERIFIED');
  assert.equal((await sales.verifyPayment(actor,sale.id,payment)).orderId,sale.orderId);
  assert.equal((await dispatch.queue(actor,date)).orders.some(item=>item.id===sale.orderId),true);
  const cancelled=await sales.cancel(actor,sale.id,{...command(),reason:'Cancelación QA antes de carga'});
  assert.deepEqual([cancelled.state,cancelled.paymentState,cancelled.operationalState],['CANCELLED','REFUND_PENDING','CANCELLED']);
  assert.equal((await inventory.sellableStock(customer,{sku:'FARO'})).sellable,1);

  const expiryQuote=await sales.quote(actor,quoteBody());
  await sales.confirm(actor,expiryQuote.id,confirmation(expiryQuote.totalPyg));
  current=new Date(current.getTime()+10*60_000);
  await assert.rejects(sales.verifyPayment(actor,expiryQuote.id,{...payment,...command(),reference:'LATE-QA'}),{code:'INVALID_TRANSITION'});
  await Promise.all([sales.expireDue(),sales.expireDue()]);
  assert.equal((await sales.get(actor,expiryQuote.id)).state,'EXPIRED');
  assert.equal(Number((await store.one('SELECT COUNT(*) AS n FROM audit WHERE org_id=? AND action=?',orgId,`sales.${expiryQuote.id}.expire`))!.n),1);
  assert.equal((await inventory.sellableStock(customer,{sku:'FARO'})).sellable,1);
  const stale=await sales.quote(actor,quoteBody());
  await save([{sku:'FARO',catalog:{pricePyg:110000}}]);
  await assert.rejects(sales.confirm(actor,stale.id,confirmation(stale.totalPyg)),{code:'VERSION_CONFLICT'});
  assert.equal((await sales.get(actor,stale.id)).totalPyg,115000);
  assert.equal((await sales.quote(actor,quoteBody())).totalPyg,125000);
  const activeQuote=await sales.quote(actor,quoteBody());
  await save([{sku:'FARO',catalog:{active:false}}]);
  await assert.rejects(sales.confirm(actor,activeQuote.id,confirmation(activeQuote.totalPyg)),{code:'VERSION_CONFLICT'});
}
test('NX-03 protege cotización, última unidad, pago, cancelación y vencimiento en SQLite',async t=>{
  await exercise(t,new Store(':memory:'));
});
if (process.env.NX03_TEST_POSTGRES==='true') {
  test('NX-03 conserva el flujo y los bloqueos con el runtime PostgreSQL aislado',async t=>{
    const url=new URL(process.env.DATABASE_URL??'');
    assert(url.hostname==='127.0.0.1' && url.port==='55463' && url.pathname==='/nexora_test' && url.username==='nexora_runtime');
    const store=new PostgresStore(url.toString());
    await store.verify();
    await exercise(t,store);
  });
}
