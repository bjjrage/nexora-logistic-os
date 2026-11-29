import express from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from '../server/db.ts';
import { createApp } from '../server/app.ts';

const root = resolve('.local/qa-nx01');
const originalDist = resolve(root,'original/deploy/portal/dist');
const portalDist = resolve('deploy/portal/dist');
for (const path of [originalDist, portalDist]) {
  if (!existsSync(resolve(path,'index.html'))) throw new Error('Falta un build QA: '+path);
}
mkdirSync(root,{recursive:true});
const db = new Store(':memory:');
const app = createApp(db);
const original = express();
original.use('/portal',express.static(originalDist));
original.use(app);
const currentUrl = 'http://127.0.0.1:3049';
const originalUrl = 'http://127.0.0.1:3050';
await once(app.listen(3049,'127.0.0.1'),'listening');
await once(original.listen(3050,'127.0.0.1'),'listening');

let staffCookie = '';
async function send(path: string, body: object) {
  const response = await fetch(currentUrl+path,{method:'POST',headers:{
    'Content-Type':'application/json','X-Requested-With':'logistics-os',cookie:staffCookie,
  },body:JSON.stringify({commandId:randomUUID(),...body})});
  if (!response.ok) throw new Error(path+' '+response.status+' '+await response.text());
  staffCookie = response.headers.get('set-cookie')?.split(';')[0] ?? staffCookie;
  return response.json();
}

const password = () => randomBytes(18).toString('base64url')+'!a9';
const accounts = {
  admin: {username:'qa-nx01-admin',password:password()},
  logistics: {username:'qa-nx01-logistica',password:password()},
  commercial: {username:'qa-nx01-comercial',password:password()},
};
await send('/api/setup',{organizationName:'NX-01 QA',timezone:'America/Asuncion',...accounts.admin});
const location = (await send('/api/inventory/locations',{code:'QA-CENTRAL',name:'Depósito Central QA',kind:'DEPOT'})).id;
const north = (await send('/api/inventory/locations',{code:'QA-NORTE',name:'Depósito Norte QA',kind:'DEPOT'})).id;
for (const [mode, account] of [['logistics',accounts.logistics],['commercial',accounts.commercial]] as const) {
  const name = mode==='logistics' ? 'Mayorista QA' : 'Comercio QA';
  const clientId = (await send('/api/clients',{name})).id;
  if (mode==='commercial') {
    const res = await fetch(currentUrl+'/api/clients/'+clientId+'/service-mode',{method:'POST',
      headers:{'Content-Type':'application/json','X-Requested-With':'logistics-os',cookie:staffCookie},
      body:JSON.stringify({serviceMode:'COMMERCIAL'})});
    if (!res.ok) throw new Error(await res.text());
  }
  await send('/api/customer-access',{clientId,name,...account});
  const productId = (await send('/api/inventory/products',{clientId,sku:'SKU-QA-01',name:'Mercadería QA',tracking:'QUANTITY'})).id;
  await send('/api/inventory/receipts',{clientId,productId,locationId:location,quantity:12,reference:'QA-CENTRAL-001'});
  await send('/api/inventory/receipts',{clientId,productId,locationId:north,quantity:8,reference:'QA-NORTE-001'});
  const orderId = (await send('/api/orders',{clientId,externalId:'PEDIDO-QA-001',orderDate:'2026-11-05',
    destination:'Dirección QA',recipientName:'Receptor QA',lines:[{productId,quantity:2}]})).id;
  const {parcels:[parcel]} = await send('/api/orders/'+orderId+'/reserve',{locationId:location});
  const {org_id:orgId} = (await db.one('SELECT org_id FROM parcels WHERE id=?',parcel.id))!;
  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=';
  for (const kind of ['PHOTO','SIGNATURE']) {
    const evidenceId = (await send('/api/evidence',{parcelId:parcel.id,filename:kind+'.png',mimeType:'image/png',dataBase64:image})).id;
    await db.run('INSERT INTO quad_proofs(id,org_id,parcel_id,kind,evidence_id,source_hash,created_at) VALUES(?,?,?,?,?,?,?)',
      randomUUID(),orgId,parcel.id,kind,evidenceId,randomUUID(),'2026-11-05T13:00:00.000Z');
  }
  if (mode==='commercial') await db.run('INSERT INTO merchant_stock VALUES(?,?,?,?,?)',orgId,clientId,productId,10,randomUUID());
}
writeFileSync(resolve(root,'cuentas-qa.json'),JSON.stringify({currentUrl,originalUrl,accounts},null,2));
console.log('Portal QA NX-01 en http://127.0.0.1:3049/portal/ · Histórico en http://127.0.0.1:3050/portal/');
