import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../server/db.ts';
import { Sales } from '../server/sales.ts';
import { FiscalInvoices } from '../server/fiscal-invoices.ts';
import { FacturaSend, invoicePayload, type InvoiceInput, fiscalConfig } from '../server/facturasend.ts';
import { billingFixture } from './support/billing-fixture.ts';
import { fiscalTestConfig, mockFiscalProvider, cdc, result, issuer } from './support/fiscal-fixture.ts';

const draft:InvoiceInput = {
  clientId:null,receiver:{name:'Receptor QA',identity:{kind:'CI',number:'1234567'}},presence:1,transaction:'SERVICES',
  condition:{kind:'CASH',paymentType:1},lines:[{code:'QA',description:'Servicio QA',unit:77,vatRate:10,quantity:2,unitPrice:11000}],
};

test('Factura manual mantiene identidad y número frente a concurrencia, pérdida de respuesta y reinicio',async t=>{
  const db=new Store(':memory:');
  t.after(()=>db.close());
  const {actor,client}=await billingFixture(db);
  fiscalTestConfig(t,actor.orgId);
  let calls=0;
  const provider=mockFiscalProvider({create:async()=>{calls++;throw new Error('timeout');}});
  const service=new FiscalInvoices(db,new Sales(db),()=>provider);
  const id=crypto.randomUUID();
  const [saved,duplicate]=await Promise.all([service.manual(actor,id,0,draft),service.manual(actor,id,0,draft)]);
  assert.equal(saved.id,duplicate.id);
  assert.equal(saved.total,22000);
  await assert.rejects(service.manual(actor,id,0,{...draft,presence:2}),{code:'VERSION_CONFLICT'});
  const second=await service.manual(actor,crypto.randomUUID(),0,{...draft,clientId:client});
  const issued=await Promise.all([saved,saved,second].map(invoice=>service.panelIssue(actor,invoice.id,invoice.revision)));
  assert.equal(calls,2);
  assert.deepEqual(new Set(issued.map(invoice=>invoice.number)),new Set(['001-002-0000008','001-002-0000009']));
  await db.run("UPDATE fiscal_invoices SET state='SUBMITTING',updated_at=? WHERE org_id=? AND id=?",new Date(0).toISOString(),actor.orgId,id);
  const restarted=new FiscalInvoices(db,new Sales(db),()=>provider);
  assert.equal((await restarted.read(actor,id)).state,'UNCERTAIN');
  assert.equal((await restarted.panelIssue(actor,id,saved.revision)).state,'UNCERTAIN');
  const recovered=await restarted.reconcile(actor,id);
  assert.equal(recovered.state,'GENERATED');
  assert.equal(recovered.cdc,cdc);
  assert.equal(calls,2);
  assert.equal((await restarted.download(actor,id,'pdf')).toString(),'%PDF-1.4');
  assert.equal((await restarted.read(actor,id)).files.pdf,true);
  await assert.rejects(restarted.download({...actor,role:'OPERATIONS'},id,'pdf'),{code:'FORBIDDEN'});
  await assert.rejects(restarted.read({...actor,orgId:crypto.randomUUID()},id),{code:'NOT_FOUND'});
});

test('FacturaSend aplica contrato PYG, autorización literal y borrador sin depender de configSetApi.test',async t=>{
  const org=crypto.randomUUID();
  fiscalTestConfig(t,org);
  const {config}=fiscalConfig(process.env,org);
  assert(config);
  assert.equal(fiscalConfig({...process.env,NODE_ENV:'production'},org).config,null);
  assert.equal(fiscalConfig({...process.env,FACTURASEND_DEV_OFFLINE_VERIFIED_UNTIL:'2000-01-01'},org).config,null);
  const amount=invoicePayload({id:org,establishment:'001',point:'002',number:8},draft,'2026-11-27T15:00:00');
  assert.match(amount.cliente.codigo,/^[a-f0-9]{15}$/);
  assert.equal(amount.items[0].precioUnitario,11000);
  assert.equal(amount.items[0].ivaProporcion,100);
  assert.equal(amount.condicion.entregas?.[0].monto,22000);
  const calls:string[]=[];
  t.mock.method(globalThis,'fetch',async(url:string,options:RequestInit)=>{
    calls.push(url);
    assert.equal(new Headers(options.headers).get('Authorization'),'Bearer '+config.token);
    if(url.endsWith('/system/backend/params'))return Response.json({success:true,result:{configSetApi:{test:false},params:{
      ruc:issuer.ruc,razonSocial:issuer.name,timbradoNumero:issuer.timbrado,timbradoFecha:issuer.timbradoDate,
      actividadesEconomicas:[{codigo:'100',descripcion:'Actividad QA'}],
      establecimientos:[{codigo:'001',direccion:'Dirección QA',telefono:'555',email:'qa@example.com',departamento:1,distrito:1,ciudad:1}],
    }}});
    assert(url.endsWith('/lote/create?draft=true&xml=true'));
    assert.equal(options.method,'POST');
    assert.deepEqual(JSON.parse(String(options.body)),[amount]);
    return Response.json({success:true,result:{loteId:15,deList:[{cdc,numero:'001-002-0000008',xml:'<rDE/>'}]}});
  });
  const adapter=new FacturaSend(config);
  assert.deepEqual(await adapter.issuer(),issuer);
  assert.equal((await adapter.create({id:org,establishment:'001',point:'002',number:8},draft,'2026-11-27T15:00:00')).cdc,result.cdc);
  assert.equal(calls.length,2);
});

test('FacturaSend concilia por número y acepta la respuesta por CDC que omite el CDC en el cuerpo',async t=>{
  const id=crypto.randomUUID();
  fiscalTestConfig(t,id);
  const {config}=fiscalConfig(process.env,id);
  assert(config);
  const number={id,establishment:'001',point:'002',number:8};
  const other='2'.repeat(44);
  t.mock.method(globalThis,'fetch',async(url:string,options:RequestInit)=>{
    if(url.endsWith('/de/numero/1/001/002/0000008')) {
      return Response.json({success:true,deList:[{cdc},{cdc:other}]});
    }
    if(url.includes('/de/cdc/'))return Response.json({success:true,result:{situacion:-1,is_conectado:0,lote_id:15}});
    if(url.endsWith('/de/xml/'+other))return new Response('<rDE><dInfoEmi>otra operación</dInfoEmi></rDE>');
    if(url.endsWith('/de/xml/'+cdc))return new Response('<rDE><dInfoEmi>NEXORA-'+id+'</dInfoEmi></rDE>');
    assert(url.endsWith('/de/pdf'));
    assert.deepEqual(JSON.parse(String(options.body)),{cdcList:[{cdc}]});
    return new Response('%PDF-1.4');
  });
  const adapter=new FacturaSend(config);
  assert.equal((await adapter.find(number))?.cdc,cdc);
  assert.deepEqual(await adapter.find(number,cdc),result);
  assert.equal((await adapter.file(cdc,'pdf')).toString(),'%PDF-1.4');
});
