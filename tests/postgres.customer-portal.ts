import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PostgresStore} from '../server/postgres.ts';
import {Logistics} from '../server/domain.ts';
import {Transfers} from '../server/merchant-transfers.ts';
import {MerchantStock} from '../server/merchant-stock.ts';
import {Inventory} from '../server/inventory.ts';

test('PostgreSQL aislado: consulta y exportación del portal conservan el aislamiento y los permisos del runtime',async()=>{
  const url=new URL(process.env.DATABASE_URL??'');
  assert.ok(['127.0.0.1','localhost'].includes(url.hostname)&&url.pathname==='/nexora_test');
  const store=new PostgresStore(url.toString()),orgId=randomUUID(),id=randomUUID(),rollback=Error('PORTAL_ROLLBACK');
  const command=()=>({commandId:randomUUID()});
  try {
    await store.verify();
    await assert.rejects(store.transaction(async()=>{
      await store.run('INSERT INTO organizations VALUES(?,?,?)',orgId,'Portal QA aislado','America/Asuncion');
      await store.run('INSERT INTO users(id,org_id,username,name,password_hash,role,driver_id) VALUES(?,?,?,?,?,?,NULL)',id,orgId,'portal-qa-'+id,'QA','unusable-fixture','ADMIN');
      const actor={id,orgId,name:'QA',role:'ADMIN' as const,driverId:null},domain=new Logistics(store),inventory=new Inventory(store);
      const a=(await domain.createClient(actor,{...command(),name:'Mayorista A'})).id,b=(await domain.createClient(actor,{...command(),name:'Mayorista B'})).id;
      const location=(await inventory.createLocation(actor,{...command(),code:'CENTRAL',name:'Central'})).id;
      const north=(await inventory.createLocation(actor,{...command(),code:'NORTE',name:'Depósito Norte',kind:'DEPOT'})).id;
      const privateLocation=(await inventory.createLocation(actor,{...command(),code:'PRIVADO',name:'Depósito privado B',kind:'DEPOT'})).id;
      for(const [clientId,letter] of [[a,'A'],[b,'B']]){
        const product=(await inventory.createProduct(actor,{...command(),clientId,sku:'SKU-'+letter,name:'Producto '+letter,tracking:'QUANTITY'})).id;
        await inventory.receive(actor,{...command(),clientId,productId:product,locationId:location,quantity:3,reference:'RECEPCION-'+letter});
        await inventory.receive(actor,{...command(),clientId,productId:product,locationId:letter==='A'?north:privateLocation,quantity:3,reference:'OTRA-ENTRADA'});
        if(letter==='A'){
          const serial=(await inventory.createProduct(actor,{...command(),clientId,sku:'SKU-A-SERIE',name:'Serie A',tracking:'SERIAL'})).id;
          await inventory.receive(actor,{...command(),clientId,productId:serial,locationId:north,quantity:2,serials:[{serial:'NORTE-1'},{serial:'NORTE-2'}]});
        }
        await inventory.createOrder(actor,{...command(),clientId,externalId:'PEDIDO-'+letter,orderDate:'2026-11-05',destination:'Destino',recipientName:'Receptor',lines:[{productId:product,quantity:1}]});
      }
      for(const [clientId,own,foreign] of [[a,'A','B'],[b,'B','A']]){
        const customer={...actor,role:'CUSTOMER',clientId};
        const catalog=await inventory.catalogPage(customer,{limit:1});
        assert.equal(catalog.total,own==='A'?2:1);
        assert.match(catalog.items[0].sku,new RegExp('SKU-'+own));
        assert.equal((await inventory.catalogPage(customer,{q:'SKU-'+foreign})).total,0);
        await assert.rejects(()=>inventory.catalogPage(customer,{clientId:clientId===a?b:a}),{code:'FORBIDDEN'});
        const movements=await inventory.movementsPage(customer,{clientId:clientId===a?b:a,q:'RECEPCION-',limit:1});
        assert.equal(movements.total,1);assert.equal(movements.items[0].sku,'SKU-'+own);
        assert.equal(movements.items[0].toLocationName,'Central');
        const depots=await inventory.locationStockPage(customer,{clientId:clientId===a?b:a});
        assert.equal(depots.total,2);
        assert.equal(depots.items.find(item=>item.id===location)?.quantity,3);
        assert.equal(depots.items.find(item=>item.id===(own==='A'?north:privateLocation))?.quantity,own==='A'?5:3);
        assert(!JSON.stringify(depots).includes(own==='A'?'Depósito privado B':'Depósito Norte'));
        assert.equal((await inventory.stockPage(customer,{locationId:north})).total,own==='A'?3:0);
        const locationCsv=await inventory.exportCsv(customer,undefined,{locationId:north});
        assert.equal(locationCsv.includes('Depósito Norte'),own==='A');assert(!locationCsv.includes('Depósito privado B'));
        for(const csv of [await inventory.exportCsv(customer),await inventory.exportMovementsCsv(customer),await inventory.exportOrdersCsv(customer,clientId===a?b:a)]){
          assert.ok(csv.includes('SKU-'+own));assert.ok(!csv.includes('SKU-'+foreign));
        }
        assert.equal((await inventory.movementsPage(customer,{q:'RECEPCION-'+foreign})).total,0);
        assert.equal((await inventory.orders(customer)).total,1);
      }
      const merchant = new MerchantStock(store), customer = {...actor, id:randomUUID(),role:'CUSTOMER' as const,clientId:a,serviceMode:'COMMERCIAL' as const};
      await store.run('INSERT INTO customer_accounts(id,org_id,client_id,name,username,password_hash,enabled,created_at) VALUES(?,?,?,?,?,?,1,?)',
        customer.id,orgId,a,'Comercio A','qa-'+customer.id,'synthetic',new Date().toISOString());
      const rows = [{sku:'SKU-A',quantity:12},{sku:'PROPIO',name:'Solo depósito propio',quantity:0}];
      const draft = await merchant.preview(customer,{rows});
      const request = {rows,token:draft.token,commandId:randomUUID()};
      assert.equal((await merchant.save(customer,request)).count,2);
      assert.equal((await merchant.save(customer,request)).count,2);
      assert.equal((await inventory.catalogPage(customer,{own:'zero'})).total,1);
      assert.equal((await inventory.stockPage(customer,{q:'PROPIO'})).total,0);
      const bCatalog=await inventory.catalogPage({...customer,clientId:b},{own:'all'});
      assert.equal(bCatalog.total,0);
      const deleteRows=[{sku:'SKU-A',quantity:null}];
      const removal=await merchant.preview(customer,{rows:deleteRows});
      const edits=[{sku:'SKU-A',quantity:5}];
      const change=await merchant.preview(customer,{rows:edits});
      await merchant.save(customer,{rows:edits,token:change.token,commandId:randomUUID()});
      await assert.rejects(merchant.save(customer,{rows:deleteRows,token:removal.token,commandId:randomUUID()}),{code:'VERSION_CONFLICT'});
      await assert.rejects(merchant.preview(customer,{rows:[{sku:'X-NUEVO',name:'Prueba',quantity:1},{sku:'x-nuevo',quantity:2}]}),{code:'VALIDATION_ERROR'});
      const transfers=new Transfers(store), idTransfer=randomUUID();
      const productId=(await inventory.catalogPage(customer,{q:'SKU-A',own:'positive'})).items[0].id;
      const manifest={id:idTransfer,locationId:north,items:[{productId,quantity:4}]};
      const cancelled=randomUUID();
      await transfers.prepare(customer,{...manifest,id:cancelled});
      await transfers.dispatch(customer,cancelled,true);
      await transfers.dispatch(customer,cancelled,true);
      assert.equal((await inventory.catalogPage(customer,{own:'positive'})).items[0].ownQuantity,5);
      await transfers.prepare(customer,manifest);
      await transfers.prepare(customer,manifest);
      await assert.rejects(transfers.prepare(customer,{...manifest,id:randomUUID()}),{code:'INVALID_TRANSITION'});
      assert.equal((await inventory.catalogPage(customer,{own:'positive'})).items[0].ownQuantity,1);
      await assert.rejects(transfers.dispatch({...customer,clientId:b},idTransfer,false),{code:'NOT_FOUND'});
      await transfers.dispatch(customer,idTransfer,false);
      const transit=(await transfers.board(customer,false)).transfers.find(t=>t.id===idTransfer)!;
      const receipt={id:idTransfer,revision:transit.revision,commandId:randomUUID(),items:[{productId,quantity:3}]};
      await assert.rejects(transfers.receive(customer,receipt),{code:'FORBIDDEN'});
      await transfers.receive(actor,receipt);
      await transfers.receive(actor,receipt);
      const partial=(await transfers.board(customer,false)).transfers.find(t=>t.id===idTransfer)!;
      assert.equal(partial.state,'DIFFERENCE');assert.equal(partial.items[0].received,3);
      assert.equal((await inventory.movementsPage(customer,{q:idTransfer})).total,1);
      await store.run('UPDATE customer_accounts SET enabled=0 WHERE id=?',customer.id);
      await assert.rejects(merchant.preview(customer,{rows}),{code:'FORBIDDEN'});
      const invalid={...actor,role:'CUSTOMER',clientId:null};
      await assert.rejects(()=>inventory.exportOrdersCsv(invalid),(error:any)=>error.code==='FORBIDDEN');
      await assert.rejects(()=>inventory.exportMovementsCsv({...actor,role:'DRIVER'}),(error:any)=>error.code==='FORBIDDEN');
      throw rollback;
    }),error=>error===rollback);
    assert.equal(await store.one('SELECT id FROM organizations WHERE id=?',orgId),undefined);
  } finally {await store.close();}
});
