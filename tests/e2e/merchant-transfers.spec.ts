import {test,expect} from '@playwright/test';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {Store} from '../../server/db.ts';
import {createApp} from '../../server/app.ts';

test('reserva, despacho y dos recepciones de un remito',async({page,browser})=>{
  test.setTimeout(120000);
  const store=new Store(':memory:'),server=createApp(store).listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const ctx=await browser.newContext({viewport:{width:390,height:844}}),customer=await ctx.newPage();
  const headers={'X-Requested-With':'logistics-os'};
  async function seed(path:string,data:Record<string,unknown>){
    const response=await page.request.post(base+path,{headers,data:{commandId:randomUUID(),...data}});
    expect(response.ok(),await response.text()).toBeTruthy();return response.json();
  }
  try{
    await seed('/api/setup',{organizationName:'Prueba',timezone:'America/Asuncion',username:'qa-admin',password:'Prueba-12345'});
    const c=await seed('/api/clients',{name:'Comercio QA'});
    await store.run('UPDATE clients SET service_mode=? WHERE id=?','COMMERCIAL',c.id);
    await seed('/api/customer-access',{clientId:c.id,name:'QA',username:'qa-cliente',password:'Prueba-12345'});
    const depot=await seed('/api/inventory/locations',{name:'Central QA',code:'CENTRAL',kind:'DEPOT'});
    const p=await seed('/api/inventory/products',{clientId:c.id,sku:'QA-01',name:'Libro',tracking:'QUANTITY'});
    const org=(await store.one('SELECT org_id FROM clients WHERE id=?',c.id))!.org_id;
    await store.run('INSERT INTO merchant_stock VALUES(?,?,?,?,?)',org,c.id,p.id,15,randomUUID());
    await customer.request.post(base+'/api/customer/login',{headers,data:{username:'qa-cliente',password:'Prueba-12345'}});
    await customer.goto(base+'/portal/#inventario/envios');
    await customer.getByLabel('Depósito de destino').selectOption(depot.id);
    await customer.getByLabel('Agregar producto').selectOption(p.id);
    await customer.getByRole('spinbutton').fill('10');
    await customer.getByRole('button',{name:'Reservar y preparar remito'}).click();
    await expect(customer.getByText('En preparación',{exact:true})).toBeVisible();
    expect((await store.one('SELECT quantity FROM merchant_stock'))!.quantity).toBe(5);
    await customer.getByRole('button',{name:'Confirmar entrega al transporte'}).click();
    await expect(customer.getByText('En tránsito',{exact:true})).toBeVisible();
    expect(await store.one('SELECT quantity FROM inventory_balances')).toBeUndefined();
    await page.goto(base);
    await page.getByRole('navigation',{name:'Navegación principal'}).getByRole('button',{name:'Inventario',exact:true}).click();
    await page.getByRole('button',{name:'Recibir mercadería',exact:true}).click();
    for(const [qty,state] of [[8,'Con diferencias'],[2,'Recibido']] as const){
      await page.getByRole('button',{name:'Registrar recepción'}).click();
      await page.getByLabel('Recibido ahora · QA-01').fill(String(qty));
      await page.getByRole('button',{name:'Confirmar cantidades recibidas'}).click();
      await expect(page.getByText(state,{exact:true}).first()).toBeVisible();
      await customer.getByRole('button',{name:'Actualizar envíos'}).click();
      await expect(customer.getByText(state,{exact:true})).toBeVisible();
      expect((await store.one('SELECT quantity FROM inventory_balances'))!.quantity).toBe(qty===8?8:10);
      if(qty===8){
        await expect(customer.getByText(/2 faltantes/)).toBeVisible();
        await customer.screenshot({path:'.local/transferencia-parcial.png',fullPage:true});
      }
    }
  }finally{await ctx.close();await new Promise<void>(resolve=>server.close(()=>resolve()));await store.close()}
});
