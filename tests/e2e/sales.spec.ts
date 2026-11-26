import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {test,expect} from '@playwright/test';
import {createApp} from '../../server/app.ts';
import {passwordHash} from '../../server/auth.ts';
import {Store} from '../../server/db.ts';
import {PostgresStore} from '../../server/postgres.ts';

test('NX-03: Operaciones cotiza, reserva, acredita y el comercio consulta su venta',async({page,browser})=>{
  test.setTimeout(90000);
  let store:Store|PostgresStore=new Store(':memory:');
  if (process.env.NX03_TEST_POSTGRES==='true') {
    const url=new URL(process.env.DATABASE_URL??'');
    if (url.hostname!=='127.0.0.1'||url.port!=='55463'||url.pathname!=='/nexora_test'||url.username!=='nexora_runtime')
      throw Error('Esta prueba requiere PostgreSQL aislado.');
    await store.close();
    store=new PostgresStore(url.toString());
    await store.verify();
  }
  const server=createApp(store).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const customerContext=await browser.newContext({viewport:{width:390,height:844}});
  const customer=await customerContext.newPage();
  const password='Ventas-Sinteticas-03!';
  const org=randomUUID(), suffix=org.slice(0,8), username='ventas-qa-'+suffix, merchant='comercio-qa-'+suffix;
  const headers={'X-Requested-With':'logistics-os'};
  const date='2026-11-25';
  async function seed(path:string,data:object) {
    const response=await page.request.post(origin+path,{headers,data:{commandId:randomUUID(),...data}});
    expect(response.ok(),await response.text()).toBeTruthy();
    return response.json();
  }
  try {
    await store.run('INSERT INTO organizations(id,name,timezone) VALUES(?,?,?)',org,'Ventas QA','America/Asuncion');
    await store.run('INSERT INTO users(id,org_id,username,name,password_hash,role) VALUES(?,?,?,?,?,?)',randomUUID(),org,username,'QA',passwordHash(password),'ADMIN');
    await page.goto(origin);
    await page.getByLabel('Usuario',{exact:true}).fill(username);
    await page.getByLabel('Contraseña',{exact:true}).fill(password);
    await page.getByRole('button',{name:'Ingresar',exact:true}).click();
    await page.getByRole('button',{name:'Ventas',exact:true}).click();
    const {id:clientId}=await seed('/api/clients',{name:'Comercio QA'});
    await seed('/api/customer-access',{clientId,name:'Comercio QA',username:merchant,password});
    const {id:locationId}=await seed('/api/inventory/locations',{code:'CENTRAL',name:'Central QA',kind:'DEPOT'});
    const {id:productId}=await seed('/api/inventory/products',{clientId,sku:'FARO',name:'Faro de prueba',tracking:'QUANTITY'});
    await seed('/api/inventory/receipts',{clientId,locationId,productId,quantity:1});
    await store.run('UPDATE inventory_products SET price_pyg=? WHERE org_id=? AND id=?',100000,org,productId);
    await page.reload();
    await page.getByRole('button',{name:'Ventas',exact:true}).click();
    await page.getByRole('button',{name:'Nueva cotización'}).click();
    const quote=page.locator('form').filter({has:page.getByRole('heading',{name:'Cotización',exact:true})});
    await quote.getByRole('combobox',{name:'Comercio'}).selectOption(clientId);
    for (const [label,value] of [['Comprador','Comprador QA'],['Teléfono','0981000000'],['Dirección','Destino QA'],['Zona de entrega','Zona QA'],
      ['Fecha de entrega',date],['Flete (PYG)','15000'],['Reserva (minutos)','10'],['SKU 1','FARO'],['Cantidad 1','1']]) {
      await quote.getByLabel(label,{exact:true}).fill(value);
    }
    await quote.getByRole('checkbox',{name:/Cobertura/}).check();
    await quote.getByRole('button',{name:'Guardar cotización'}).click();
    const detail=page.getByRole('region',{name:'Detalle de venta'});
    await expect(detail.getByText('Cotizada',{exact:true})).toBeVisible();
    await detail.getByRole('button',{name:'Confirmar y reservar'}).click();
    await detail.getByLabel('Referencia de aceptación').fill('Llamada confirmada QA');
    await detail.getByRole('checkbox',{name:/El comprador aceptó/}).check();
    await detail.getByRole('button',{name:'Reservar stock'}).click();
    await expect(detail.getByText('Esperando pago',{exact:true})).toBeVisible();
    await expect(detail.getByRole('button',{name:'Ver pedido operativo'})).toHaveCount(0);
    const sales=await (await page.request.get(origin+'/api/sales')).json();
    const sale=sales.items[0];
    const queue=async()=>await (await page.request.get(origin+'/api/routing/queue?date='+date)).json();
    expect(JSON.stringify(await queue())).not.toContain(sale.orderId);
    await detail.getByRole('button',{name:'Verificar pago'}).click();
    await detail.getByLabel('Fuente de acreditación').fill('Extracto sintético QA');
    await detail.getByLabel('Referencia bancaria').fill('REF-SINTETICA');
    await detail.getByLabel('Importe acreditado (PYG)').fill('115000');
    await detail.getByRole('checkbox',{name:/Verifiqué la acreditación/}).check();
    await detail.getByRole('button',{name:'Registrar pago verificado'}).click();
    await expect(detail.getByText('Verificado',{exact:true})).toBeVisible();
    await expect(detail.getByRole('button',{name:'Ver pedido operativo'})).toBeVisible();
    expect(JSON.stringify(await queue())).toContain(sale.orderId);
    await page.screenshot({path:'.local/nx03-ventas-os.png',fullPage:true});

    await customer.goto(origin+'/portal/#pedidos');
    await customer.getByLabel('Usuario',{exact:true}).fill(merchant);
    await customer.getByLabel('Contraseña',{exact:true}).fill(password);
    await customer.getByRole('button',{name:'Ingresar',exact:true}).click();
    await customer.getByText(/Comprador QA · Confirmada/).click();
    await expect(customer.getByText('Verificado',{exact:true})).toBeVisible();
    await expect(customer.getByText('REF-SINTETICA',{exact:true})).toHaveCount(0);
    await expect(customer.getByRole('row').filter({hasText:'FARO'}).first()).toBeVisible();
    await customer.screenshot({path:'.local/nx03-ventas-portal.png',fullPage:true});
  } finally {
    await customerContext.close();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await store.close();
  }
});
