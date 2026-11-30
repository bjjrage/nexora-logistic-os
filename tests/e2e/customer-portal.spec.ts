import {test,expect,type Locator,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {Store} from '../../server/db.ts';
import {createApp} from '../../server/app.ts';

async function kpiAppearance(card:Locator) {
  return card.evaluate(async node=>{
    getComputedStyle(node).transform;
    await Promise.all(node.getAnimations().map(animation=>animation.finished));
    const properties=['display','background-color','color','border-top-color','border-top-width','border-radius','box-shadow','transform','padding','font-family','font-size','font-weight','line-height','letter-spacing','margin','gap','outline-color','outline-style','outline-width','transition'];
    return [node,...node.querySelectorAll(':scope > span,:scope > strong,:scope > small,:scope > small > svg')].map(element=>{
      const style=getComputedStyle(element);
      return Object.fromEntries(properties.map(property=>[property,style.getPropertyValue(property)]));
    });
  });
}

async function kpiStates(page:Page,card:Locator,screenshot?:string) {
  await page.mouse.move(0,0);await card.blur();
  const normal=await kpiAppearance(card);
  await card.hover();
  const hover=await kpiAppearance(card);
  if(screenshot)await page.screenshot({path:screenshot,fullPage:true});
  await page.mouse.move(0,0);await card.focus();await page.keyboard.press('ArrowRight');
  await expect(card).toBeFocused();await expect(card.locator(':scope:focus-visible')).toHaveCount(1);
  const focus=await kpiAppearance(card);
  await card.blur();await kpiAppearance(card);
  return {normal,hover,focus};
}

async function downloadCsv(page:Page,label:string) {
  const waiting=page.waitForEvent('download');
  await page.getByRole('link',{name:label,exact:true}).click();
  const download=await waiting,stream=await download.createReadStream();
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  const chunks:Buffer[]=[];
  for await(const chunk of stream!)chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

test('Clientes → Depósito habilita, suspende y reactiva un portal de consulta y exportación aislado',async({page,browser})=>{
  test.setTimeout(150000);
  const store=new Store(':memory:'),server=createApp(store).listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const customerContext=await browser.newContext(),customer=await customerContext.newPage();
  const otherContext=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),other=await otherContext.newPage();
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));customer.on('pageerror',error=>errors.push(error.message));
  try {
    const send=async(path:string,data:Record<string,unknown>)=>{
      const response=await page.request.post(origin+path,{headers:{'X-Requested-With':'logistics-os'},data:{commandId:randomUUID(),...data}});
      expect(response.ok(),path+': '+await response.text()).toBeTruthy();return response.json();
    };
    await send('/api/setup',{organizationName:'Nexora portal QA',timezone:'America/Asuncion',username:'qa-admin',password:'Portal-QA-Admin-2026!'});
    const a=(await send('/api/clients',{name:'Mayorista A'})).id,b=(await send('/api/clients',{name:'Mayorista B'})).id;
    for(const clientId of [a,b]) {
      await send('/api/clients/'+clientId+'/service-mode',{serviceMode:'COMMERCIAL'});
      await send('/api/clients/'+clientId+'/commercial-portal',{enabled:true});
    }
    const location=(await send('/api/inventory/locations',{code:'CENTRAL-QA',name:'Depósito Central',kind:'DEPOT'})).id;
    const north=(await send('/api/inventory/locations',{code:'NORTE-QA',name:'Depósito Norte',kind:'DEPOT'})).id;
    const privateLocation=(await send('/api/inventory/locations',{code:'PRIVADO-QA',name:'Depósito exclusivo B',kind:'DEPOT'})).id;
    let orderAId='';
    for(const [clientId,letter] of [[a,'A'],[b,'B']]){
      const product=(await send('/api/inventory/products',{clientId,sku:'SKU-'+letter,name:'Mercadería '+letter,tracking:'QUANTITY'})).id;
      await send('/api/inventory/receipts',{clientId,productId:product,locationId:location,quantity:5,reference:'INGRESO-'+letter});
      await send('/api/inventory/receipts',{clientId,productId:product,locationId:letter==='A'?north:privateLocation,quantity:3,reference:'OTRO-INGRESO-'+letter});
      const order=await send('/api/orders',{clientId,externalId:'PEDIDO-'+letter,orderDate:'2026-11-05',destination:'Destino '+letter,recipientName:'Receptor '+letter,lines:[{productId:product,quantity:1}]});
      if(letter==='A')orderAId=order.id;
    }
    await send('/api/customer-access',{clientId:b,name:'Persona B',username:'persona-b',password:'Portal-QA-B-2026!'});
    await page.goto(origin);
    await page.setViewportSize({width:1280,height:720});
    const osKpi=page.locator('.stat-card').first();
    await expect(osKpi).toBeVisible();
    const osDesktop=await kpiStates(page,osKpi,'.local/os-kpi-hover-desktop.png');
    expect(osDesktop.hover[0]['background-color']).toBe('rgb(7, 28, 56)');
    expect(osDesktop.hover[0].transform).toBe('matrix(1, 0, 0, 1, 0, -3)');
    await page.setViewportSize({width:390,height:844});
    const osMobile=await kpiStates(page,osKpi);
    await page.setViewportSize({width:1280,height:720});
    await page.getByRole('button',{name:'Clientes',exact:true}).click();
    await page.getByRole('row').filter({hasText:'Mayorista A'}).getByRole('button',{name:'Abrir ficha',exact:true}).click();
    await page.getByRole('button',{name:'Depósito',exact:true}).click();
    const staffLocations=page.getByRole('region',{name:'Depósitos y ubicaciones',exact:true});
    await expect(staffLocations.getByRole('article',{name:'Depósito Central',exact:true})).toContainText('5');
    await expect(staffLocations.getByRole('article',{name:'Depósito Norte',exact:true})).toContainText('3');
    await expect(staffLocations.getByText('Depósito exclusivo B',{exact:true})).toHaveCount(0);
    await expect(page.getByRole('heading',{name:'Acceso al portal',exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:'Abrir portal'})).toHaveAttribute('href',origin+'/portal/');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await page.getByRole('button',{name:'Ayuda: Acceso al portal',exact:true}).hover();
    await expect(page.getByRole('tooltip')).toContainText('gestiona su catálogo y depósito propio');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await page.getByRole('button',{name:'Ayuda: Usuario de ingreso',exact:true}).hover();
    await expect(page.getByRole('tooltip')).toContainText('Entre 3 y 80 caracteres');
    await page.mouse.move(0,0);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await page.getByRole('button',{name:'Ayuda: Contraseña',exact:true}).focus();
    await expect(page.getByRole('tooltip')).toContainText('Entre 6 y 128 caracteres');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await page.getByLabel('Nombre de la persona',{exact:true}).fill('Persona A');
    await page.getByLabel('Usuario de ingreso',{exact:true}).fill('persona-a');
    await page.getByLabel('Contraseña',{exact:true}).fill('Portal-QA-A-2026!');
    await page.getByRole('button',{name:'Habilitar usuario',exact:true}).click();
    const account=page.getByRole('article',{name:'Acceso de Persona A',exact:true});
    await expect(account.getByText('Activo',{exact:true})).toBeVisible();
    await expect(page.getByText('Persona B',{exact:true})).toHaveCount(0);
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:'.local/customer-depot-access-desktop.png',fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'Ayuda: Contraseña',exact:true}).click();
    await expect(page.getByRole('tooltip')).toBeVisible();
    const helpBounds=await page.getByRole('tooltip').boundingBox();
    expect(helpBounds!.x).toBeGreaterThanOrEqual(0);expect(helpBounds!.x+helpBounds!.width).toBeLessThanOrEqual(390);
    await page.getByLabel('Nombre de la persona',{exact:true}).click();
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:'.local/customer-depot-access-mobile.png',fullPage:true});

    await customer.goto(origin+'/portal/');
    await expect(customer.getByRole('heading',{name:'Portal de clientes',exact:true})).toBeVisible();
    await customer.getByLabel('Usuario',{exact:true}).fill('persona-a');
    await customer.getByLabel('Contraseña',{exact:true}).fill('Portal-QA-A-2026!');
    await customer.getByRole('button',{name:'Ingresar',exact:true}).click();
    await expect(customer.getByRole('heading',{name:'Mi mercadería',exact:true})).toBeVisible();
    expect((await customer.request.get(origin+'/api/session')).status()).toBe(200);
    expect((await (await customer.request.get(origin+'/api/session')).json()).user).toBeNull();
    const customerLocations=customer.getByRole('region',{name:'Depósitos y ubicaciones',exact:true});
    await expect(customerLocations.getByRole('article',{name:'Depósito Central',exact:true})).toContainText('5');
    await expect(customerLocations.getByRole('article',{name:'Depósito Norte',exact:true})).toContainText('3');
    await expect(customer.getByText('Depósito exclusivo B',{exact:true})).toHaveCount(0);
    const desktopNav=customer.getByRole('navigation',{name:'Navegación del cliente',exact:true});
    await expect(desktopNav.getByRole('link')).toHaveText(['Inicio','Productos','Inventario','Conversaciones','Mi bot','Ventas/Pedidos','Configuración']);

    await other.goto(origin+'/portal/#productos');
    await other.getByLabel('Usuario',{exact:true}).fill('persona-b');
    await other.getByLabel('Contraseña',{exact:true}).fill('Portal-QA-B-2026!');
    await other.getByRole('button',{name:'Ingresar',exact:true}).click();
    const mobileNav=other.getByRole('navigation',{name:'Navegación móvil',exact:true});
    await expect(mobileNav.getByRole('link')).toHaveCount(7);
    await expect(mobileNav.getByRole('link',{name:'Productos',exact:true})).toHaveAttribute('aria-current','page');
    await expect(other.getByRole('cell',{name:/Mercadería B/})).toBeVisible();
    await expect(other.getByRole('cell',{name:/Mercadería A/})).toHaveCount(0);
    await mobileNav.getByRole('link',{name:'Inventario'}).click();
    await expect(other.getByRole('cell',{name:/Mercadería B/}).first()).toBeVisible();
    await expect(other.getByText('Depósito Norte',{exact:true})).toHaveCount(0);
    await other.getByRole('link',{name:'Movimientos',exact:true}).click();
    await expect(other.getByRole('cell',{name:'INGRESO-B',exact:true})).toBeVisible();
    await expect(other.getByRole('cell',{name:'INGRESO-A',exact:true})).toHaveCount(0);
    await mobileNav.getByRole('link',{name:'Ventas/Pedidos'}).click();
    await expect(other.getByRole('heading',{name:'PEDIDO-B',exact:true})).toBeVisible();
    await expect(other.getByRole('heading',{name:'PEDIDO-A',exact:true})).toHaveCount(0);

    await desktopNav.getByRole('link',{name:'Productos',exact:true}).click();
    await expect(customer.getByRole('cell',{name:/Mercadería A/})).toBeVisible();
    await expect(customer.getByRole('cell',{name:/Mercadería B/})).toHaveCount(0);
    await expect(customer.getByRole('button',{name:'Nuevo producto',exact:true})).toBeVisible();
    await customer.getByRole('textbox',{name:'Buscar productos'}).fill('SKU-B');
    await expect(customer.getByText('Sin productos para esta búsqueda.')).toBeVisible();
    const simulateUnavailable = '**/api/customer-data/inventory/products?*';
    let failRequest: () => void = () => {};
    const waitForFailure = new Promise<void>(resolve => { failRequest = resolve; });
    await customer.route(simulateUnavailable, async route => {
      await waitForFailure;
      await route.fulfill({status:503,json:{error:{message:'Catálogo temporalmente no disponible.'}}});
    }, {times:1});
    await customer.getByRole('textbox',{name:'Buscar productos'}).clear();
    await expect(customer.getByRole('status').filter({hasText:'Consultando catálogo…'})).toBeVisible();
    failRequest();
    await expect(customer.getByRole('alert').filter({hasText:'Catálogo temporalmente no disponible.'})).toBeVisible();
    await expect(customer.getByText('Sin productos en el catálogo.')).toHaveCount(0);
    await customer.getByRole('button',{name:'Actualizar'}).click();
    await expect(customer.getByRole('cell',{name:/Mercadería A/})).toBeVisible();
    await customer.screenshot({path:'.local/nx01-productos-escritorio.png',fullPage:true});

    for(const [label,subheading,file] of [
      ['Conversaciones','Bandeja','conversaciones'],
      ['Mi bot','MANU Comercial','mi-bot'],
      ['Configuración','Mi acceso','configuracion'],
    ]){
      await mobileNav.getByRole('link',{name:label}).click();
      await expect(other.getByRole('heading',{name:subheading,exact:true})).toBeVisible();
      if(file==='conversaciones') await expect(other.getByRole('navigation',{name:'Lista de conversaciones',exact:true})).toBeVisible();
      else if(file==='mi-bot') await expect(other.getByRole('region',{name:'Indicadores de MANU'})).toBeVisible();
      else await expect(other.getByRole('button',{name:'Guardar límite',exact:true})).toBeVisible();
      expect(await other.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await other.screenshot({path:'.local/nx01-'+file+'-movil.png',fullPage:true});
    }
    await desktopNav.getByRole('link',{name:'Inicio',exact:true}).click();
    const metrics=customer.getByRole('region',{name:'Resumen de cuenta',exact:true}).getByRole('button');
    await expect(metrics).toHaveCount(5);
    for(const [index,metric] of (await metrics.all()).entries()){
      expect(await kpiStates(customer,metric,index===0?'.local/customer-kpi-hover-desktop.png':undefined)).toEqual(osDesktop);
    }
    await customer.screenshot({path:'.local/customer-home-desktop.png',fullPage:true});
    await customer.setViewportSize({width:390,height:844});
    expect(await kpiStates(customer,metrics.first(),'.local/customer-kpi-hover-mobile.png')).toEqual(osMobile);
    expect(await customer.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await customer.screenshot({path:'.local/customer-home-mobile.png',fullPage:true});
    await customer.setViewportSize({width:1280,height:720});
    await customer.getByRole('button',{name:'Ver existencias en Depósito Norte',exact:true}).click();
    const stockTable=customer.getByRole('table');
    await expect(stockTable.getByRole('cell').filter({hasText:'Depósito Norte'})).toBeVisible();
    await expect(stockTable.getByRole('cell').filter({hasText:'Depósito Central'})).toHaveCount(0);
    await customer.screenshot({path:'.local/nx01-inventario-escritorio.png',fullPage:true});
    const northernCsv=await downloadCsv(customer,'Exportar inventario');
    expect(northernCsv).toContain('Depósito Norte');expect(northernCsv).not.toContain('Depósito Central');
    await customer.getByRole('button',{name:'Quitar filtro de depósito',exact:true}).click();
    await expect(stockTable.getByRole('cell').filter({hasText:'Depósito Central'})).toBeVisible();
    const filtered=customer.waitForResponse(response=>new URL(response.url()).pathname==='/api/customer-data/inventory/stock'&&new URL(response.url()).searchParams.get('status')==='AVAILABLE');
    await customer.getByRole('button',{name:'Ver stock disponible',exact:true}).click();
    expect((await filtered).status()).toBe(200);
    await expect(customer.getByRole('cell',{name:'Disponible',exact:true})).toHaveCount(2);
    await expect(customer.getByRole('cell').filter({hasText:'Mercadería A'})).toHaveCount(2);
    await expect(customer.getByText('Mercadería B',{exact:true})).toHaveCount(0);
    const inventory=await downloadCsv(customer,'Exportar inventario');
    expect(inventory).toContain('SKU-A');expect(inventory).not.toContain('SKU-B');
    // The isolated database already drives the order and parcel. Attach a synthetic photo
    // to exercise the existing delivery evidence route without a live provider.
    const reserved=await send('/api/orders/'+orderAId+'/reserve',{locationId:location});
    const parcelId=reserved.parcels[0].id;
    const photo='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=';
    const {id:evidenceId}=await send('/api/evidence',{parcelId,filename:'foto-qa.png',mimeType:'image/png',dataBase64:photo});
    const parcel=await store.one('SELECT org_id,shipment_id FROM parcels WHERE id=?',parcelId);
    expect(parcel).toBeTruthy();
    await store.run('INSERT INTO quad_proofs(id,org_id,parcel_id,kind,evidence_id,source_hash,created_at) VALUES(?,?,?,?,?,?,?)',
      randomUUID(),parcel!.org_id,parcelId,'PHOTO',evidenceId,'evidencia-sintetica-nx01',new Date().toISOString());
    const proofPath='/api/customer-data/quadminds/shipments/'+parcel!.shipment_id+'/proofs';
    const photoPath='/api/customer-data/customer-evidence/'+evidenceId;
    expect((await other.request.get(origin+proofPath)).status()).toBe(404);
    expect((await other.request.get(origin+photoPath)).status()).toBe(404);

    await customer.getByRole('link',{name:'Ventas/Pedidos',exact:true}).click();
    await expect(customer.getByRole('heading',{name:'PEDIDO-A',exact:true})).toBeVisible();
    await customer.getByRole('button',{name:'Ver comprobantes de entrega'}).click();
    const photoLink=customer.getByRole('link',{name:'Ver foto',exact:true});
    await expect(photoLink).toHaveAttribute('href',photoPath);
    const image=await customer.request.get(origin+photoPath);
    expect(image.status()).toBe(200);
    expect(image.headers()['content-type']).toBe('image/png');
    expect((await image.body()).toString('base64')).toBe(photo);
    await customer.screenshot({path:'.local/nx01-pedidos-escritorio.png',fullPage:true});
    await expect(customer.getByText('PEDIDO-B',{exact:true})).toHaveCount(0);
    const orders=await downloadCsv(customer,'Exportar pedidos');
    expect(orders).toContain('PEDIDO-A');expect(orders).not.toContain('PEDIDO-B');
    await customer.getByRole('link',{name:'Inventario',exact:true}).click();
    await customer.getByRole('link',{name:'Movimientos',exact:true}).click();
    await expect(customer.getByRole('cell',{name:'INGRESO-A',exact:true})).toBeVisible();
    const movements=await downloadCsv(customer,'Exportar movimientos');
    expect(movements).toContain('INGRESO-A');expect(movements).not.toContain('INGRESO-B');
    expect(movements).toContain('Depósito Central');expect(movements).toContain('Depósito Norte');
    await customer.getByLabel('Buscar en tus movimientos',{exact:true}).fill('Depósito Norte');
    await expect(customer.getByRole('cell',{name:'OTRO-INGRESO-A',exact:true})).toBeVisible();
    await expect(customer.getByRole('cell',{name:'INGRESO-A',exact:true})).toHaveCount(0);
    const forced=await customer.request.get(origin+'/api/orders/export.csv?clientId='+b);
    expect(forced.status()).toBe(200);expect(await forced.text()).not.toContain('PEDIDO-B');
    await customer.getByLabel('Buscar en tus movimientos',{exact:true}).fill('sin-resultados');
    await expect(customer.getByText('No hay movimientos para esta búsqueda.',{exact:true})).toBeVisible();
    await customer.getByLabel('Buscar en tus movimientos',{exact:true}).fill('INGRESO-A');
    await expect(customer.getByRole('cell',{name:'INGRESO-A',exact:true})).toBeVisible();
    await customer.screenshot({path:'.local/customer-portal-desktop.png',fullPage:true});
    await customer.setViewportSize({width:390,height:844});
    expect(await customer.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await customer.screenshot({path:'.local/customer-portal-mobile.png',fullPage:true});

    await account.getByRole('button',{name:'Suspender acceso de Persona A',exact:true}).click();
    await expect(account.getByText('Suspendido',{exact:true})).toBeVisible();
    expect((await customer.request.get(origin+'/api/customer-data/orders/export.csv')).status()).toBe(401);
    expect((await customer.request.get(origin+'/api/customer-data/inventory/products')).status()).toBe(401);
    await customer.getByRole('link',{name:'Mi bot',exact:true}).click();
    await expect(customer.getByRole('button',{name:'Ingresar',exact:true})).toBeVisible();
    await account.getByRole('button',{name:'Reactivar acceso de Persona A',exact:true}).click();
    await expect(account.getByText('Activo',{exact:true})).toBeVisible();
    await customer.getByLabel('Usuario',{exact:true}).fill('persona-a');
    await customer.getByLabel('Contraseña',{exact:true}).fill('Portal-QA-A-2026!');
    await customer.getByRole('button',{name:'Ingresar',exact:true}).click();
    await expect(customer.getByRole('heading',{name:'MANU Comercial',exact:true})).toBeVisible();
    const portalPath=origin+'/api/customer-data/manu/settings';
    await page.getByRole('button',{name:'Ficha',exact:true}).click();
    await page.getByRole('button',{name:'Volver a Mayorista',exact:true}).click();
    await expect(page.getByRole('button',{name:'Habilitar panel comercial',exact:true})).toBeVisible();
    expect((await customer.request.get(portalPath)).status()).toBe(403);
    expect((await customer.request.get(origin+'/api/customer-data/inventory')).status()).toBe(200);
    await customer.reload();
    await expect(customer.getByRole('link',{name:'Mi bot',exact:true})).toHaveCount(0);
    await page.getByRole('button',{name:'Habilitar panel comercial',exact:true}).click();
    await expect(page.getByRole('button',{name:'Volver a Mayorista',exact:true})).toBeVisible();
    await customer.reload();
    await expect(customer.getByRole('heading',{name:'MANU Comercial',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Depósito',exact:true}).click();
    await account.getByRole('button',{name:'Restablecer acceso',exact:true}).click();
    const recovery=account.getByLabel('Enlace privado de recuperación',{exact:true});
    await expect(recovery).toBeVisible();
    expect(await recovery.inputValue()).toMatch(new RegExp('^'+origin+'/portal/#restablecer='));
    await customer.goto(await recovery.inputValue());
    await customer.getByLabel('Nueva contraseña',{exact:true}).fill('Portal-QA-Recuperada-2026!');
    await customer.getByLabel('Repetir contraseña',{exact:true}).fill('Portal-QA-Recuperada-2026!');
    await customer.getByRole('button',{name:'Guardar nueva contraseña',exact:true}).click();
    await expect(customer.getByRole('heading',{name:'Contraseña actualizada',exact:true})).toBeVisible();
    await customer.getByRole('link',{name:'Ir al inicio de sesión',exact:true}).click();
    await expect(customer.getByRole('heading',{name:'Portal de clientes',exact:true})).toBeVisible();
    expect(errors).toEqual([]);
  } catch(error) {
    await page.screenshot({path:'.local/customer-depot-failure.png',fullPage:true}).catch(()=>{});
    await customer.screenshot({path:'.local/customer-portal-failure.png',fullPage:true}).catch(()=>{});
    throw error;
  } finally {
    await Promise.all([customerContext.close(),otherContext.close()]);await page.goto('about:blank');
    const closed=new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    server.closeAllConnections();await closed;await store.close();
  }
});
