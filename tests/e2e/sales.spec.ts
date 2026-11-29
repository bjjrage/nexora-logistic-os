import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {test,expect} from '@playwright/test';
import {createApp} from '../../server/app.ts';
import {hash,passwordHash} from '../../server/auth.ts';
import {Store} from '../../server/db.ts';
import {PostgresStore} from '../../server/postgres.ts';

test('NX-03: la API confirma y habilita el pedido, Chromium monitorea',async({page,browser,request})=>{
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
  const checkoutToken=randomBytes(32).toString('base64url');
  const paymentToken=randomBytes(32).toString('base64url');
  const otherToken=randomBytes(32).toString('base64url');
  const saved={credentials:process.env.NEXORA_SALES_CREDENTIALS,policies:process.env.NEXORA_SALES_POLICIES};
  const checkoutHeaders={...headers,Authorization:'Bearer '+checkoutToken};
  const paymentHeaders={...headers,Authorization:'Bearer '+paymentToken};
  const otherHeaders={...headers,Authorization:'Bearer '+otherToken};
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
    await store.run('UPDATE clients SET service_mode=? WHERE id=?','COMMERCIAL',clientId);
    await seed('/api/customer-access',{clientId,name:'Comercio QA',username:merchant,password});
    const {id:locationId}=await seed('/api/inventory/locations',{code:'CENTRAL',name:'Central QA',kind:'DEPOT'});
    const {id:productId}=await seed('/api/inventory/products',{clientId,sku:'FARO',name:'Faro de prueba',tracking:'QUANTITY'});
    await seed('/api/inventory/receipts',{clientId,locationId,productId,quantity:1});
    await store.run('UPDATE inventory_products SET price_pyg=? WHERE org_id=? AND id=?',100000,org,productId);
    const {id:otherClient}=await seed('/api/clients',{name:'Otro comercio QA'});
    const credentials=[];
    await store.run('UPDATE clients SET service_mode=? WHERE id=?','COMMERCIAL',otherClient);
    for(const [kind,token,scope] of [['CHECKOUT',checkoutToken,clientId],['PAYMENT',paymentToken,clientId],['CHECKOUT',otherToken,otherClient]]) {
      const id=randomUUID();
      await store.run("INSERT INTO users(id,org_id,username,name,password_hash,role,enabled) VALUES(?,?,?,?,?,'OPERATIONS',0)",id,org,'integracion-'+id,'Integración QA','unused');
      credentials.push({kind,id,orgId:org,clientId:scope,tokenHash:hash(token),...(kind==='PAYMENT'?{provider:'nx06-contract-test'}:{})});
    }
    process.env.NEXORA_SALES_CREDENTIALS=JSON.stringify(credentials);
    process.env.NEXORA_SALES_POLICIES=JSON.stringify([{orgId:org,clientId,reservationMinutes:10,zones:[{code:'QA',freightPyg:15000}]}]);

    const api='/api/commerce';
    const catalog=await request.get(origin+api+'/catalog',{headers:checkoutHeaders});
    expect(catalog.ok(),await catalog.text()).toBeTruthy();
    expect((await catalog.json()).items.map((item:{sku:string})=>item.sku)).toEqual(['FARO']);
    expect((await request.get(origin+api+'/stock?sku=FARO',{headers:otherHeaders})).status()).toBe(404);
    const stock=async()=>await (await request.get(origin+api+'/stock?sku=FARO',{headers:checkoutHeaders})).json();
    expect(await stock()).toMatchObject({sellable:1,source:'NEXORA'});
    const coverage=await request.get(origin+api+'/coverage?zone=QA',{headers:checkoutHeaders});
    expect(await coverage.json()).toMatchObject({freightPyg:15000,currency:'PYG'});
    const quote={commandId:randomUUID(),sourceRef:randomUUID(),buyerName:'Comprador QA',buyerPhone:'0981000000',
      destination:'Destino QA',coverageZone:'QA',deliveryDate:date,lines:[{sku:'FARO',quantity:1}]};
    expect((await request.post(origin+api+'/quotes',{headers,data:quote})).status()).toBe(401);
    const quoted=await request.post(origin+api+'/quotes',{headers:checkoutHeaders,data:quote});
    expect(quoted.status(),await quoted.text()).toBe(201);
    const saleQuote=await quoted.json();
    expect(saleQuote).toMatchObject({state:'QUOTED',totalPyg:115000,orderId:null});

    const confirmPath=origin+api+'/quotes/'+saleQuote.id+'/confirm';
    const confirmation={commandId:randomUUID(),accepted:true,confirmationRef:randomUUID(),totalPyg:115000};
    const confirmations=await Promise.all([1,2].map(()=>request.post(confirmPath,{headers:checkoutHeaders,data:confirmation})));
    const orders=await Promise.all(confirmations.map(async response=>{
      expect(response.ok(),await response.text()).toBeTruthy();
      return response.json();
    }));
    const [sale]=orders;
    expect(sale).toMatchObject({state:'AWAITING_PAYMENT',paymentState:'PENDING',operationalState:'RESERVED'});
    expect(sale.orderId).toBeTruthy();
    expect(orders[1].orderId).toBe(sale.orderId);
    expect((await stock()).sellable).toBe(0);
    const statusPath=origin+api+'/orders/'+sale.id;
    expect((await request.get(statusPath,{headers:otherHeaders})).status()).toBe(404);
    expect((await request.get(statusPath,{headers:paymentHeaders})).status()).toBe(401);
    expect(await (await request.get(statusPath,{headers:checkoutHeaders})).json()).toMatchObject({orderId:sale.orderId,state:'AWAITING_PAYMENT'});

    const queue=async()=>await (await page.request.get(origin+'/api/routing/queue?date='+date)).json();
    expect(JSON.stringify(await queue())).not.toContain(sale.orderId);
    await page.getByRole('button',{name:'Actualizar',exact:true}).click();
    await page.getByRole('button',{name:'Ver venta',exact:true}).click();
    const detail=page.getByRole('region',{name:'Detalle de venta'});
    await expect(detail.getByText('Esperando pago',{exact:true})).toBeVisible();
    for(const name of ['Nueva cotización','Confirmar y reservar','Verificar pago','Ver pedido operativo'])
      await expect(page.getByRole('button',{name,exact:true})).toHaveCount(0);

    const paymentPath=origin+'/api/integrations/nx06/orders/'+sale.id+'/payment';
    const payment={commandId:randomUUID(),reference:'REF-CONTRATO-QA',currency:'PYG',amountPyg:115000};
    expect((await request.post(paymentPath,{headers,data:payment})).status()).toBe(401);
    expect((await request.post(paymentPath,{headers:checkoutHeaders,data:payment})).status()).toBe(401);
    expect((await request.post(paymentPath,{headers:paymentHeaders,data:{...payment,amountPyg:1}})).status()).toBe(400);
    const legacy=await page.request.post(origin+'/api/sales/'+sale.id+'/payment/verify',{headers,data:payment});
    expect(legacy.ok()).toBeFalsy();
    expect(JSON.stringify(await queue())).not.toContain(sale.orderId);
    for(const attempt of [payment,{...payment,commandId:randomUUID()}]) {
      const confirmed=await request.post(paymentPath,{headers:paymentHeaders,data:attempt});
      expect(confirmed.ok(),await confirmed.text()).toBeTruthy();
      expect(await confirmed.json()).toMatchObject({orderId:sale.orderId,state:'CONFIRMED',paymentState:'VERIFIED'});
    }
    await page.getByRole('button',{name:'Actualizar',exact:true}).click();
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
    await expect(customer.getByText('REF-CONTRATO-QA',{exact:true})).toHaveCount(0);
    await expect(customer.getByRole('row').filter({hasText:'FARO'}).first()).toBeVisible();
    await customer.screenshot({path:'.local/nx03-ventas-portal.png',fullPage:true});
    const cancel=await request.post(statusPath+'/cancel',{headers:checkoutHeaders,data:{commandId:randomUUID(),reason:'Excepción QA'}});
    expect(cancel.ok(),await cancel.text()).toBeTruthy();
    expect(await cancel.json()).toMatchObject({state:'CANCELLED',paymentState:'REFUND_PENDING',operationalState:'CANCELLED'});
    expect((await stock()).sellable).toBe(1);

    const secondQuote=await request.post(origin+api+'/quotes',{headers:checkoutHeaders,
      data:{...quote,commandId:randomUUID(),sourceRef:randomUUID()}});
    expect(secondQuote.ok(),await secondQuote.text()).toBeTruthy();
    const {id:secondId}=await secondQuote.json();
    const secondConfirmation=await request.post(origin+api+'/quotes/'+secondId+'/confirm',{headers:checkoutHeaders,
      data:{...confirmation,commandId:randomUUID(),confirmationRef:randomUUID()}});
    expect(secondConfirmation.ok(),await secondConfirmation.text()).toBeTruthy();
    const {orderId}=await secondConfirmation.json();
    const {parcels:[parcel]}=await (await page.request.get(origin+'/api/orders/'+orderId)).json();
    await seed('/api/clients/'+clientId+'/delivery-provider',{deliveryProvider:'NEXORA'});
    const {id:driverId}=await seed('/api/drivers',{name:'Chofer QA',username:'chofer-'+suffix,password});
    const {id:vehicleId}=await seed('/api/vehicles',{plate:'QA-'+suffix,capacityWeightGrams:10000,capacityVolumeCm3:10000,odometer:0});
    const route=await seed('/api/routes',{name:'Ruta NX-03 QA',driverId,vehicleId,trackingProvider:'TRACCAR',
      startAt:new Date(Date.now()-60_000).toISOString(),endAt:new Date(Date.now()+3600_000).toISOString()});
    const assignment='/api/routes/'+route.id+'/assignments';
    const manifest={expectedVersion:1,parcelIds:[parcel.id],pickup:false};
    const blocked=await page.request.post(origin+assignment,{headers,data:{...manifest,commandId:randomUUID()}});
    expect(blocked.status(),await blocked.text()).toBe(409);
    const paid=await request.post(origin+'/api/integrations/nx06/orders/'+secondId+'/payment',{headers:paymentHeaders,
      data:{...payment,reference:'REF-CONTRATO-QA-2',commandId:randomUUID()}});
    expect(paid.ok(),await paid.text()).toBeTruthy();
    const assigned=await seed(assignment,manifest);
    const loaded=await seed('/api/routes/'+route.id+'/load-selected',{expectedVersion:assigned.version,parcelIds:[parcel.id]});
    const ready=await seed('/api/routes/'+route.id+'/ready',{expectedVersion:loaded.version});
    await seed('/api/vehicles/'+vehicleId+'/inspections',{odometer:0,fuelPercent:75,items:[{label:'Checklist QA',severity:'OK'}]});
    const dispatched=await seed('/api/routes/'+route.id+'/dispatch',{expectedVersion:ready.version});
    expect(dispatched.state).toBe('IN_PROGRESS');
    const live=await request.get(origin+api+'/orders/'+secondId,{headers:checkoutHeaders});
    expect(await live.json()).toMatchObject({orderId,state:'CONFIRMED',operationalState:'IN_TRANSIT'});
    const lateCancel=await request.post(origin+api+'/orders/'+secondId+'/cancel',{headers:checkoutHeaders,
      data:{commandId:randomUUID(),reason:'Después del despacho'}});
    expect(lateCancel.status()).toBe(409);
  } finally {
    for(const [key,value] of [['NEXORA_SALES_CREDENTIALS',saved.credentials],['NEXORA_SALES_POLICIES',saved.policies]]) {
      if(value===undefined) delete process.env[key!]; else process.env[key!]=value;
    }
    await customerContext.close();
    await new Promise<void>(resolve=>{
      server.close(()=>resolve());
      server.closeAllConnections();
    });
    await store.close();
  }
});
