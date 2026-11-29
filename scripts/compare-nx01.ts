import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, expect, type Page } from '@playwright/test';

const root = resolve('.local/qa-nx01');
const {currentUrl,originalUrl,accounts} = JSON.parse(readFileSync(resolve(root,'cuentas-qa.json'),'utf8'));
const evidence = resolve(root,'evidencia');
mkdirSync(evidence,{recursive:true});
const browser = await chromium.launch();
const result: Record<string, {differentPixels:number; boundingBox:number[]}> = {};

async function compare(page: Page, original: Buffer, recovered: Buffer) {
  return page.evaluate(async ({left,right}) => {
    const decode = async (base64:string) => {
      const bytes = Uint8Array.from(atob(base64),character=>character.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes],{type:'image/png'}));
      const canvas = new OffscreenCanvas(bitmap.width,bitmap.height);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap,0,0);
      return ctx.getImageData(0,0,bitmap.width,bitmap.height);
    };
    const [a,b] = await Promise.all([decode(left),decode(right)]);
    if (a.width!==b.width || a.height!==b.height) throw new Error('Dimensiones visuales distintas');
    let count=0, minX=a.width, minY=a.height, maxX=-1, maxY=-1;
    for (let i=0;i<a.data.length;i+=4) {
      if (a.data[i]===b.data[i] && a.data[i+1]===b.data[i+1] && a.data[i+2]===b.data[i+2] && a.data[i+3]===b.data[i+3]) continue;
      const pixel=i/4, x=pixel%a.width, y=Math.floor(pixel/a.width);
      count++;
      minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);
    }
    return {differentPixels:count,boundingBox:count?[minX,minY,maxX,maxY]:[]};
  },{left:original.toString('base64'),right:recovered.toString('base64')});
}

async function login(page: Page, url: string, account: {username:string;password:string}) {
  await page.goto(url+'/portal/');
  const home = page.getByRole('heading',{name:'Mi mercadería',exact:true});
  const username = page.getByLabel('Usuario',{exact:true});
  await expect(home.or(username)).toBeVisible();
  if (await username.isVisible()) {
    await username.fill(account.username);
    await page.getByLabel('Contraseña',{exact:true}).fill(account.password);
    await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  }
  await expect(home).toBeVisible();
}

async function exportCsv(page: Page, label: string, expected: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('link',{name:label,exact:true}).click();
  const file = await download;
  assert.match(file.suggestedFilename(),/\.csv$/);
  const content = readFileSync((await file.path())!,'utf8');
  assert.ok(content.includes(expected),label+' debe incluir '+expected);
}

try {
  for (const [screen, viewport] of [['escritorio',{width:1280,height:850}],['movil',{width:390,height:844}]] as const) {
    const context = await browser.newContext({viewport,isMobile:screen==='movil',hasTouch:screen==='movil',locale:'es-PY',timezoneId:'America/Asuncion'});
    await context.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
    const snapshots: Record<string, Buffer> = {};
    for (const [version, url] of [['original',originalUrl],['recuperado',currentUrl]] as const) {
      const page = await context.newPage();
      await login(page,url,accounts.logistics);
      const nav = page.getByRole('navigation',{name:screen==='movil'?'Navegación móvil':'Navegación del cliente',exact:true});
      await expect(nav.getByRole('button')).toHaveText(['Inicio','Inventario','Pedidos','Movimientos']);
      await expect(page.getByText('Conectado',{exact:true})).toBeVisible();
      if (version==='recuperado') {
        await page.goto(url+'/portal/#productos');
        await expect(nav.getByRole('button')).toHaveText(['Inicio','Inventario','Pedidos','Movimientos']);
      }
      const save = async(name:string) => {
        await page.mouse.move(0,0);
        await page.evaluate(async()=>{
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          await document.fonts.ready;
          window.scrollTo(0,0);
        });
        const buffer = await page.screenshot({path:resolve(evidence,screen+'-'+version+'-'+name+'.png'),fullPage:true,animations:'disabled'});
        if (version==='original') snapshots[name] = buffer;
        else result[screen+'-'+name] = await compare(page,snapshots[name],buffer);
      };
      await save('inicio');
      await nav.getByRole('button',{name:'Inventario',exact:true}).click();
      await expect(page.getByText('SKU-QA-01',{exact:true}).first()).toBeVisible();
      await exportCsv(page,'Exportar inventario','SKU-QA-01');
      await save('inventario');
      await nav.getByRole('button',{name:'Movimientos',exact:true}).click();
      await expect(page.getByText('QA-NORTE-001',{exact:true})).toBeVisible();
      await exportCsv(page,'Exportar movimientos','QA-NORTE-001');
      await save('movimientos');
      await nav.getByRole('button',{name:'Pedidos',exact:true}).click();
      await expect(page.getByRole('heading',{name:'PEDIDO-QA-001'})).toBeVisible();
      await page.getByRole('button',{name:'Ver comprobantes de entrega'}).click();
      for (const label of ['Ver foto','Ver firma']) {
        const href = await page.getByRole('link',{name:label,exact:true}).getAttribute('href');
        assert.ok(href);
        const image = await page.request.get(url+href);
        assert.equal(image.status(),200);
        assert.equal(image.headers()['content-type'],'image/png');
      }
      await exportCsv(page,'Exportar pedidos','PEDIDO-QA-001');
      await save('comprobantes');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await page.close();
    }
    await context.close();
  }
  const context = await browser.newContext({viewport:{width:1280,height:850}});
  await context.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
  const page = await context.newPage();
  await login(page,currentUrl,accounts.commercial);
  const nav = page.getByRole('navigation',{name:'Navegación del cliente',exact:true});
  await expect(nav.getByRole('link')).toHaveText(['Inicio','Productos','Inventario','Conversaciones','Mi bot','Ventas/Pedidos','Configuración']);
  await nav.getByRole('link',{name:'Productos',exact:true}).click();
  await expect(page.getByRole('row').filter({hasText:'SKU-QA-01'})).toBeVisible();
  await page.screenshot({path:resolve(evidence,'escritorio-comercial-productos.png'),fullPage:true,animations:'disabled'});
  await page.goto(currentUrl);
  await page.getByLabel('Usuario',{exact:true}).fill(accounts.admin.username);
  await page.getByLabel('Contraseña',{exact:true}).fill(accounts.admin.password);
  await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await page.getByRole('button',{name:'Clientes',exact:true}).click();
  await page.getByRole('row').filter({hasText:'Mayorista QA'}).getByRole('button',{name:'Abrir ficha',exact:true}).click();
  const selector = page.getByRole('combobox',{name:'Modalidad de servicio',exact:true});
  await expect(selector).toHaveValue('LOGISTICS');
  for (const mode of ['COMMERCIAL','LOGISTICS']) {
    await selector.selectOption(mode);
    const saved = page.waitForResponse(response=>response.request().method()==='POST' && new URL(response.url()).pathname.endsWith('/service-mode'));
    const save = page.getByRole('button',{name:'Guardar modalidad',exact:true});
    await save.click();
    assert.equal((await saved).status(),200);
    await expect(save).toBeDisabled();
    await expect(selector).toBeEnabled();
    await expect(selector).toHaveValue(mode);
  }
  await context.close();
  assert.equal(Object.keys(result).length,8);
  assert.ok(Object.values(result).every(screen=>screen.differentPixels===0),'Hay diferencias visuales en el portal logístico.');
} finally {
  await browser.close();
  writeFileSync(resolve(evidence,'comparacion.json'),JSON.stringify(result,null,2));
  console.log(result);
}
