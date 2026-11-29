import {mkdir,readFile,writeFile} from 'node:fs/promises';
import express from 'express';
import {createSession} from '../server/auth.ts';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {Store} from '../server/db.ts';
import {seedManuQA} from '../tests/support/manu-qa.ts';
import {createApp} from '../server/app.ts';
import {startSaleExpiry} from '../server/sales.ts';

if(process.env.NODE_ENV==='production')throw Error('QA requiere un entorno privado local.');
const directory=resolve('.local/nx04-qa');
await mkdir(directory,{recursive:true});
const stateFile=resolve(directory,'private.json');
const database=resolve(directory,'qa.sqlite');
if(existsSync(database)!==existsSync(stateFile))throw Error('Datos QA incompletos. Revisá el directorio privado.');
const store=new Store(database);
const merchants=existsSync(stateFile)?JSON.parse(await readFile(stateFile,'utf8')) as Awaited<ReturnType<typeof seedManuQA>>:
  await store.transaction(async()=>{
    const fixtures=await seedManuQA(store);
    await store.run('UPDATE clients SET commercial_portal=0 WHERE org_id=? AND id=?',fixtures[1].actor.orgId,fixtures[1].actor.clientId);
    return fixtures;
  });
if(!existsSync(stateFile)){
  await writeFile(stateFile,JSON.stringify(merchants),{flag:'wx',mode:0o600});
  await writeFile(resolve(directory,'accesos.txt'),merchants.map(m=>m.label+' · '+m.username+' · '+m.password).join('\n'),{flag:'wx',mode:0o600});
}
process.env.NEXORA_SALES_CREDENTIALS=JSON.stringify(merchants.map(m=>m.credential));
process.env.NEXORA_SALES_POLICIES=JSON.stringify(merchants.map(m=>m.policy));
process.env.NEXORA_NX04_QA='1';
process.env.ROUTING_NOMINATIM_URL=process.env.ROUTING_NOMINATIM_URL??'http://127.0.0.1:8089';
process.env.NEXORA_NX04_ZONES_FILE=resolve(directory,'synthetic-zones.json');
// Synthetic QA scope around the indexed QA address. No operational zone is activated.
const ring=[[-57.62,-25.32],[-57.61,-25.32],[-57.61,-25.30],[-57.62,-25.30],[-57.62,-25.32]];
await writeFile(process.env.NEXORA_NX04_ZONES_FILE,JSON.stringify({source:'QA_SYNTHETIC',version:'qa-1',merchants:merchants.map(({actor})=>({
  orgId:actor.orgId,clientId:actor.clientId,coverage:{type:'FeatureCollection',features:[{type:'Feature',properties:{code:'QA'},geometry:{type:'Polygon',coordinates:[ring]}}]},
}))}));
const qa=express();
qa.use('/__qa',(req,res,next)=>{
  if(req.headers.host!=='127.0.0.1:3054' || (req.method==='POST' && req.headers.origin!=='http://127.0.0.1:3054')){
    res.sendStatus(403);return;
  }
  res.set({'Cache-Control':'no-store','X-Frame-Options':'DENY'});
  next();
});
qa.get('/__qa',(_req,res)=>res.type('html').send(
  '<!doctype html><html lang="es"><meta charset="utf-8"><title>NX-04 QA</title><h1>NX-04 QA</h1>'
  + '<form method="post"><button name="profile" value="os">Administración OS</button> '
  + '<button name="profile" value="A">Cliente A</button> <button name="profile" value="B">Cliente B</button></form></html>'));
qa.post('/__qa',express.urlencoded({extended:false,limit:'1kb'}),async(req,res)=>{
  const orgId=merchants[0].actor.orgId;
  if(req.body.profile==='os'){
    const admin=await store.one("SELECT id FROM users WHERE org_id=? AND role='ADMIN' AND enabled=1",orgId);
    if(!admin){res.sendStatus(404);return;}
    await createSession(store,admin.id,res);
    res.redirect(303,'/');return;
  }
  const merchant=merchants.find(m=>m.label===req.body.profile);
  if(!merchant){res.sendStatus(404);return;}
  const account=await store.one('SELECT id FROM customer_accounts WHERE org_id=? AND client_id=? AND username=? AND enabled=1',orgId,merchant.actor.clientId,merchant.username);
  if(!account){res.sendStatus(404);return;}
  await createSession(store,account.id,res,true);
  res.redirect(303,'/portal/');
});
qa.use(createApp(store));
const app=qa.listen(3054,'127.0.0.1',()=>console.log('QA privada en http://127.0.0.1:3054/__qa'));
const stop=startSaleExpiry(store,()=>console.error('Falló la revisión de reservas QA.'));
process.on('SIGTERM',()=>app.close(async()=>{await stop();await store.close();}));
