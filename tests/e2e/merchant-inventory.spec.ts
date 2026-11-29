import { test, expect } from '@playwright/test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import * as XLSX from 'xlsx';
import { Store } from '../../server/db.ts';
import { createApp } from '../../server/app.ts';

test('el comercio carga, importa, filtra, edita y elimina su inventario', async ({ page, browser }) => {
  test.setTimeout(90000);
  const db = new Store(':memory:');
  const server = createApp(db).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as {port:number}).port;
  const second = await browser.newContext();
  const b = await second.newPage();
  const send = (path: string, body: Record<string,unknown>) => page.request.post(origin + path, {
    headers:{'X-Requested-With':'logistics-os'},data:{commandId:randomUUID(), ...body},
  });
  const report = '.local/merchant-';
  try {
    expect((await send('/api/setup',{organizationName:'Prueba local',timezone:'America/Asuncion',username:'os-qa',password:'Prueba-12345'})).ok()).toBe(true);
    for (const suffix of ['a','b']) {
      const client = await send('/api/clients',{name:'Prueba '+suffix});
      expect(client.ok()).toBe(true);
      const {id:clientId}=await client.json();
      await db.run('UPDATE clients SET service_mode=? WHERE id=?','COMMERCIAL',clientId);
      expect((await send('/api/customer-access',{clientId,username:'tienda-'+suffix,name:'Tienda '+suffix,password:'Prueba-12345'})).ok()).toBe(true);
    }
    for (const [tab,suffix] of [[page,'a'],[b,'b']] as const) {
      await tab.goto(origin+'/portal/#inventario/propio');
      await tab.getByLabel('Usuario',{exact:true}).fill('tienda-'+suffix);
      await tab.getByLabel('Contraseña',{exact:true}).fill('Prueba-12345');
      await tab.getByRole('button',{name:'Ingresar',exact:true}).click();
      await expect(tab.getByText('Tu depósito propio está vacío.')).toBeVisible();
    }
    await page.getByRole('button',{name:'Carga manual'}).click();
    await page.getByLabel('SKU',{exact:true}).fill('QA-01');
    await page.getByLabel('Producto',{exact:true}).fill('Cuaderno');
    await page.getByLabel('Cantidad final').fill('7');
    await page.getByRole('button',{name:'Revisar',exact:true}).click();
    await page.getByRole('button',{name:'Confirmar carga'}).click();
    const row = page.getByRole('row').filter({hasText:'QA-01'});
    await expect(row.getByRole('cell',{name:'7',exact:true})).toBeVisible();

    await page.getByRole('button',{name:'Importar Excel',exact:true}).click();
    const downloading=page.waitForEvent('download');
    await page.getByRole('button',{name:'Descargar plantilla'}).click();
    expect((await downloading).suggestedFilename()).toBe('Inventario-propio.xlsx');
    const book=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['SKU','Producto','Cantidad'],['QA-01','Cuaderno',12],['0002','Lápiz',0]]),'Inventario');
    await page.getByLabel('Planilla Excel').setInputFiles({name:'inventario.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})});
    await page.getByRole('button',{name:'Revisar',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Revisar cambios'})).toBeVisible();
    await page.screenshot({path:report+'excel.png',fullPage:true});
    await page.getByRole('button',{name:'Confirmar carga'}).click();
    await expect(row.getByRole('cell',{name:'12',exact:true})).toBeVisible();
    await page.getByLabel('Filtrar existencias propias').selectOption('zero');
    await expect(page.getByRole('cell',{name:/Lápiz/})).toBeVisible();
    await expect(row).toHaveCount(0);
    const exportPath = await page.getByRole('link',{name:'Exportar Excel'}).getAttribute('href');
    const exported = XLSX.read(await (await page.request.get(origin+exportPath)).body(),{type:'buffer'});
    expect(XLSX.utils.sheet_to_json(exported.Sheets[exported.SheetNames[0]])).toEqual([{SKU:'0002',Producto:'Lápiz',Cantidad:0}]);
    await page.getByLabel('Filtrar existencias propias').selectOption('');
    await page.screenshot({path:report+'escritorio.png',fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await row.getByRole('button',{name:'Editar'}).click();
    await page.getByLabel('Cantidad final').fill('9');
    await page.getByRole('button',{name:'Revisar',exact:true}).click();
    await page.getByRole('button',{name:'Confirmar carga'}).click();
    await expect(row.getByRole('cell',{name:'Cantidad 9',exact:true})).toBeVisible();
    await page.screenshot({path:report+'movil.png',fullPage:true});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await b.reload();
    await expect(b.getByText('Tu depósito propio está vacío.')).toBeVisible();
    await row.getByRole('button',{name:'Eliminar'}).click();
    await page.getByRole('button',{name:'Revisar',exact:true}).click();
    await page.getByRole('button',{name:'Confirmar eliminación'}).click();
    await expect(row).toHaveCount(0);
    await page.getByRole('link',{name:'Stock NEXORA',exact:true}).click();
    await expect(page.getByText('Sin existencias.',{exact:true})).toBeVisible();
    await page.goto(origin+'/portal/#productos');
    const catalogRow = page.getByRole('row').filter({hasText:'QA-01'});
    await catalogRow.getByRole('button',{name:'Cargar stock'}).click();
    await expect(page.getByLabel('SKU',{exact:true})).toHaveValue('QA-01');
    await page.getByLabel('Cantidad final').fill('2');
    await page.getByRole('button',{name:'Revisar',exact:true}).click();
    await page.getByRole('button',{name:'Confirmar carga'}).click();
    await expect(page.getByRole('status').filter({hasText:'Cambios guardados'})).toBeVisible();
    await page.goto(origin+'/portal/#inventario/propio');
    await expect(row.getByRole('cell',{name:'Cantidad 2',exact:true})).toBeVisible();
  } finally {
    await second.close();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await db.close();
  }
});
