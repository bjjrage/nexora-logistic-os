import { randomBytes,randomUUID } from 'node:crypto';
import { hash,passwordHash,type Actor } from '../../server/auth.ts';
import type { Database } from '../../server/database.ts';
import { Logistics } from '../../server/domain.ts';
import { Inventory } from '../../server/inventory.ts';
import { Manu } from '../../server/manu.ts';
import { Sales } from '../../server/sales.ts';
import { setClientServiceMode, setCommercialPortal } from '../../server/client-service-mode.ts';

export async function seedManuQA(store:Database) {
  const orgId=randomUUID(), id=randomUUID();
  const admin:Actor={orgId,id,role:'ADMIN',name:'QA',driverId:null};
  await store.run('INSERT INTO organizations(id,name,timezone) VALUES(?,?,?)',orgId,'NX-04 QA','America/Asuncion');
  await store.run("INSERT INTO users(id,org_id,username,name,password_hash,role) VALUES(?,?,?,?,?,'ADMIN')",id,orgId,'qa-'+id,'QA',passwordHash(randomBytes(32).toString('hex')));
  const domain=new Logistics(store), inventory=new Inventory(store), manu=new Manu(store,new Sales(store));
  const command=()=>({commandId:randomUUID()});
  const depot=await inventory.createLocation(admin,{...command(),code:'QA',kind:'DEPOT',name:'Depósito QA'});
  const merchants=[];
  for(const label of ['A','B']) {
    const name='Comercio QA '+label;
    const {id:clientId}=await domain.createClient(admin,{...command(),name});
    await setClientServiceMode(store,admin,clientId,{serviceMode:'COMMERCIAL'});
    await setCommercialPortal(store,admin,clientId,{enabled:true});
    const principal=randomUUID(), token=randomBytes(32).toString('base64url'),password=randomBytes(20).toString('base64url');
    const username='qa-'+label.toLowerCase()+'-'+orgId.slice(0,8);
    await store.run("INSERT INTO users(id,org_id,username,name,password_hash,role,enabled) VALUES(?,?,?,?,?,'OPERATIONS',0)",principal,orgId,'qa-'+principal,'Integración QA','disabled');
    await store.run('INSERT INTO customer_accounts(id,org_id,client_id,name,username,password_hash,enabled,created_at) VALUES(?,?,?,?,?,?,1,?)',randomUUID(),orgId,clientId,name,username,passwordHash(password),new Date().toISOString());
    const productId=randomUUID();
    const now=new Date().toISOString();
    await store.run('INSERT INTO inventory_products(id,org_id,client_id,sku,name,variant,tracking,description,price_pyg,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',productId,orgId,clientId,'FARO-QA','Faro '+label,'Ámbar','QUANTITY','Faro de prueba del comercio '+label,10000,now,now);
    await inventory.receive(admin,{...command(),clientId,productId,locationId:depot.id,quantity:2});
    const actor={...admin,id:principal,role:'OPERATIONS' as const,clientId,integration:{kind:'CHECKOUT' as const}};
    await store.transaction(()=>manu.configure(actor,{name:'MANU '+label,business:name,tone:'Breve',instructions:'',active:true,monthlyCents:100,revision:0}));
    merchants.push({label,actor,token,username,password,credential:{id:principal,orgId,clientId,kind:'CHECKOUT',tokenHash:hash(token)},
      policy:{orgId,clientId,reservationMinutes:15,zones:[{code:'QA',freightPyg:1500}]}});
  }
  return merchants;
}
