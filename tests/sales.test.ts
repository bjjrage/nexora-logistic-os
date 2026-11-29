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
import {salesActor,type SalesActor} from '../server/sales-config.ts';
import {hash} from '../server/auth.ts';
import {createApp} from '../server/app.ts';
import {FiscalInvoices} from '../server/fiscal-invoices.ts';
import {fiscalTestConfig,mockFiscalProvider,result} from './support/fiscal-fixture.ts';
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
  const customer:Actor={id:customerId,orgId,role:'CUSTOMER',clientId:a.id,name:'QA',driverId:null,serviceMode:'COMMERCIAL'};
  let current = new Date('2026-11-25T12:00:00Z');
  const sales=new Sales(store,()=>current);
  const checkout:SalesActor={...actor,clientId:a.id,integration:{kind:'CHECKOUT'}};
  const paymentActor:SalesActor={...actor,clientId:a.id,integration:{kind:'PAYMENT',provider:'nx06-contract-test'}};
  const originalPolicies=process.env.NEXORA_SALES_POLICIES;
  t.after(()=>{if(originalPolicies===undefined) delete process.env.NEXORA_SALES_POLICIES; else process.env.NEXORA_SALES_POLICIES=originalPolicies;});
  const setPolicy=(freightPyg:number)=>{process.env.NEXORA_SALES_POLICIES=JSON.stringify([{orgId,clientId:a.id,reservationMinutes:10,
    zones:[{code:'QA',freightPyg}]}]);};
  setPolicy(15000);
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
  const quoteBody=(sku='FARO')=>({...command(),sourceRef:randomUUID(),
    buyerName:'Comprador QA',buyerPhone:'0999000000',destination:'Dirección QA',coverageZone:'QA',
    deliveryDate:date,lines:[{sku,quantity:1}]});
  const confirmation=(totalPyg:number,confirmationRef=randomUUID())=>({...command(),accepted:true,confirmationRef,totalPyg});
  await assert.rejects(sales.quote(checkout,{...quoteBody(),freightPyg:1}));
  await assert.rejects(sales.quote(checkout,{...quoteBody(),clientId:b.id}));
  await assert.rejects(sales.quote(customer,quoteBody()),{code:'FORBIDDEN'});
  await assert.rejects(sales.quote(actor,quoteBody()),{code:'FORBIDDEN'});
  await assert.rejects(sales.quote(checkout,quoteBody('INACTIVO')),{code:'INVALID_TRANSITION'});
  await assert.rejects(sales.quote(checkout,quoteBody('PROPIO')),{code:'INSUFFICIENT_STOCK'});
  await assert.rejects(sales.quote(checkout,{...quoteBody(),coverageZone:'UNKNOWN'}),{code:'INVALID_TRANSITION'});
  assert.throws(()=>sales.coverage({...checkout,clientId:b.id},{zone:'QA'}),{code:'INVALID_TRANSITION'});
  const staleFreight=await sales.quote(checkout,quoteBody());
  setPolicy(16000);
  await assert.rejects(sales.confirm(checkout,staleFreight.id,confirmation(staleFreight.totalPyg)),{code:'VERSION_CONFLICT'});
  setPolicy(15000);

  const quoteA=quoteBody();
  const first=await sales.quote(checkout,quoteA);
  assert.equal((await sales.quote(checkout,quoteA)).id,first.id);
  const second=await sales.quote(checkout,quoteBody());
  assert.equal(first.totalPyg,115000);
  const acceptance=[first,second].map(sale=>confirmation(sale.totalPyg));
  const results=await Promise.allSettled([first,second].map((sale,index)=>sales.confirm(checkout,sale.id,acceptance[index])));
  const wins=results.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
  assert.equal(wins.length,1);
  const loser=results.find(result=>result.status==='rejected');
  assert.equal(loser?.reason.code,'INSUFFICIENT_STOCK');
  const sale=wins[0];
  assert.equal((await sales.confirm(checkout,sale.id,acceptance[results.findIndex(result=>result.status==='fulfilled')])).orderId,sale.orderId);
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

  const payment={...command(),reference:'REF-QA-1',currency:'PYG',amountPyg:115000};
  await assert.rejects(sales.verifyPayment(checkout,sale.id,payment),{code:'FORBIDDEN'});
  await assert.rejects(sales.verifyPayment(actor,sale.id,payment),{code:'FORBIDDEN'});
  await assert.rejects(sales.verifyPayment({...paymentActor,clientId:b.id},sale.id,payment),{code:'NOT_FOUND'});
  await assert.rejects(sales.verifyPayment(customer,sale.id,payment),{code:'FORBIDDEN'});
  await assert.rejects(sales.verifyPayment(paymentActor,sale.id,{...payment,amountPyg:100000}),{code:'VALIDATION_ERROR'});
  assert.equal((await sales.verifyPayment(paymentActor,sale.id,payment)).paymentState,'VERIFIED');
  assert.equal((await sales.verifyPayment(paymentActor,sale.id,payment)).orderId,sale.orderId);
  assert.equal((await dispatch.queue(actor,date)).orders.some(item=>item.id===sale.orderId),true);
  const fiscalPrincipal=crypto.randomUUID();
  await store.run("INSERT INTO users(id,org_id,username,name,password_hash,role,enabled) VALUES(?,?,?,?,?,'OPERATIONS',0)",
    fiscalPrincipal,orgId,'fiscal-qa-'+fiscalPrincipal,'Fiscal QA','unused');
  const fiscalToken=Buffer.alloc(32,17).toString('base64url');
  const priorKeys=process.env.NEXORA_SALES_CREDENTIALS;
  t.after(()=>{if(priorKeys===undefined)delete process.env.NEXORA_SALES_CREDENTIALS;else process.env.NEXORA_SALES_CREDENTIALS=priorKeys;});
  process.env.NEXORA_SALES_CREDENTIALS=JSON.stringify([{kind:'FISCAL',id:fiscalPrincipal,orgId,clientId:a.id,tokenHash:hash(fiscalToken)}]);
  const fiscalActor=await salesActor(store,'Bearer '+fiscalToken,'FISCAL');
  await assert.rejects(salesActor(store,'Bearer '+fiscalToken,'CHECKOUT'),{code:'FORBIDDEN'});
  fiscalTestConfig(t,orgId);
  let sent=0;
  const provider=mockFiscalProvider({create:async(_number,draft)=>{
    sent++;
    assert.equal(draft.clientId,a.id);
    assert.equal(draft.receiver.name,'Comprador QA');
    assert.equal(draft.lines.length,2);
    assert.equal(draft.lines[0].unitPrice,100000);
    assert.equal(draft.lines[1].unitPrice,15000);
    return result;
  }});
  const fiscal=new FiscalInvoices(store,sales,()=>provider);
  await assert.rejects(fiscal.issueSale(fiscalActor,sale.id),{code:'FISCAL_SALE_DATA_REQUIRED'});
  await fiscal.setSaleData(actor,sale.id,{
    receiver:{kind:'CI',number:'1234567'},presence:2,paymentType:1,
    lines:[{productId:faro.productId,vatRate:10,unit:77}],freight:{vatRate:5,unit:77},
  });
  const snapshot=await fiscal.panelSale(actor,sale.id);
  assert.equal(snapshot.total,115000);
  const requests=await Promise.all([fiscal.panelIssue(actor,snapshot.id,snapshot.revision),fiscal.issueSale(fiscalActor,sale.id)]);
  assert.equal(requests[0].id,requests[1].id);
  assert.equal(sent,1);
  assert.equal((await fiscal.read(actor,snapshot.id)).state,'GENERATED');
  await assert.rejects(fiscal.issueSale({...fiscalActor,clientId:b.id},sale.id),{code:'NOT_FOUND'});
  assert.equal((await sales.get(actor,sale.id)).orderId,sale.orderId);
  assert.equal((await sales.get(actor,sale.id)).paymentReference,'REF-QA-1');
  assert.equal(Number((await store.one('SELECT COUNT(*) AS n FROM inventory_orders WHERE org_id=?',orgId))!.n),1);
  assert.equal((await inventory.sellableStock(customer,{sku:'FARO'})).sellable,0);
  const httpServer=createApp(store).listen(0,'127.0.0.1');
  t.after(()=>{httpServer.closeAllConnections();return new Promise<void>(resolve=>httpServer.close(()=>resolve()));});
  await new Promise<void>(resolve=>httpServer.once('listening',resolve));
  const address=httpServer.address();
  assert(address && typeof address!=='string');
  const path='http://127.0.0.1:'+address.port+'/api/integrations/nx06/orders/'+sale.id+'/invoice';
  const headers={'Content-Type':'application/json','X-Requested-With':'logistics-os'};
  assert.equal((await fetch(path,{method:'POST',headers,body:'{}'})).status,401);
  const authorized={...headers,Authorization:'Bearer '+fiscalToken};
  assert.equal((await fetch(path,{method:'POST',headers:authorized,body:'{"totalPyg":1}'})).status,400);
  const retry=await fetch(path,{method:'POST',headers:authorized,body:'{}'});
  assert.equal(retry.status,200);
  assert.deepEqual(await retry.json(),{id:snapshot.id,saleId:sale.id,state:'GENERATED',number:requests[0].number,cdc:result.cdc,lotId:result.lotId});
  const cancelled=await sales.cancel(actor,sale.id,{...command(),reason:'Cancelación QA antes de carga'});
  assert.deepEqual([cancelled.state,cancelled.paymentState,cancelled.operationalState],['CANCELLED','REFUND_PENDING','CANCELLED']);
  assert.equal((await inventory.sellableStock(customer,{sku:'FARO'})).sellable,1);

  const expiryQuote=await sales.quote(checkout,quoteBody());
  await assert.rejects(sales.confirm(checkout,expiryQuote.id,{...acceptance[results.findIndex(result=>result.status==='fulfilled')],...command()}),{code:'VERSION_CONFLICT'});
  await sales.confirm(checkout,expiryQuote.id,confirmation(expiryQuote.totalPyg));
  await assert.rejects(sales.verifyPayment(paymentActor,expiryQuote.id,{...payment,...command()}),{code:'VERSION_CONFLICT'});
  current=new Date(current.getTime()+10*60_000);
  await assert.rejects(sales.verifyPayment(paymentActor,expiryQuote.id,{...payment,...command(),reference:'LATE-QA'}),{code:'INVALID_TRANSITION'});
  await Promise.all([sales.expireDue(),sales.expireDue()]);
  assert.equal((await sales.get(actor,expiryQuote.id)).state,'EXPIRED');
  assert.equal(Number((await store.one('SELECT COUNT(*) AS n FROM audit WHERE org_id=? AND action=?',orgId,`sales.${expiryQuote.id}.expire`))!.n),1);
  assert.equal((await inventory.sellableStock(customer,{sku:'FARO'})).sellable,1);
  const stale=await sales.quote(checkout,quoteBody());
  await save([{sku:'FARO',catalog:{pricePyg:110000}}]);
  await assert.rejects(sales.confirm(checkout,stale.id,confirmation(stale.totalPyg)),{code:'VERSION_CONFLICT'});
  assert.equal((await sales.get(actor,stale.id)).totalPyg,115000);
  assert.equal((await sales.quote(checkout,quoteBody())).totalPyg,125000);
  const activeQuote=await sales.quote(checkout,quoteBody());
  await save([{sku:'FARO',catalog:{active:false}}]);
  await assert.rejects(sales.confirm(checkout,activeQuote.id,confirmation(activeQuote.totalPyg)),{code:'VERSION_CONFLICT'});
}
test('NX-03 protege cotización, última unidad, pago, cancelación y vencimiento en SQLite',async t=>{
  await exercise(t,new Store(':memory:'));
});
if (process.env.NX03_TEST_POSTGRES==='true') {
  test('NX-03 conserva el flujo y los bloqueos con el runtime PostgreSQL aislado',async t=>{
    const url=new URL(process.env.DATABASE_URL??'');
    assert(['127.0.0.1','localhost'].includes(url.hostname) && url.pathname==='/nexora_test' && url.username==='nexora_runtime');
    assert.equal(process.env.DATABASE_LOCAL_TEST,'true');
    const store=new PostgresStore(url.toString());
    await store.verify();
    await exercise(t,store);
  });
}
