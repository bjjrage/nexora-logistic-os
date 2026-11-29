import {test, expect} from '@playwright/test';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import * as XLSX from 'xlsx';
import {Store} from '../../server/db.ts';
import {createApp} from '../../server/app.ts';

test('NX-02: edición e importación comercial muestran solo el vendible NEXORA', async ({page}) => {
  test.setTimeout(90000);
  const store = new Store(':memory:');
  const server = createApp(store).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as {port:number}).port;
  const password = 'Catalogo-Local-02!';
  async function seed(path: string, data: object) {
    const response = await page.request.post(origin + path, {
      headers:{'X-Requested-With':'logistics-os'}, data:{commandId:randomUUID(), ...data},
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  }

  try {
    await seed('/api/setup',{organizationName:'NEXORA QA',timezone:'America/Asuncion',username:'nx02-admin',password});
    const {id:clientId} = await seed('/api/clients',{name:'Comercio QA'});
    await store.run('UPDATE clients SET service_mode=? WHERE id=?','COMMERCIAL',clientId);
    await seed('/api/customer-access',{clientId,name:'Comercio QA',username:'nx02-portal',password});
    const {id:productId} = await seed('/api/inventory/products',{clientId,sku:'FARO-NEGRO',name:'Faro portátil',tracking:'QUANTITY'});
    const {id:locationId} = await seed('/api/inventory/locations',{code:'CENTRAL',name:'Depósito Central',kind:'DEPOT'});
    await seed('/api/inventory/receipts',{clientId,productId,locationId,quantity:7});
    const org = await store.one('SELECT org_id FROM clients WHERE id=?',clientId);
    await store.run('INSERT INTO merchant_stock VALUES(?,?,?,?,?)',org!.org_id,clientId,productId,100,randomUUID());

    await page.goto(origin + '/portal/#productos');
    await page.getByLabel('Usuario',{exact:true}).fill('nx02-portal');
    await page.getByLabel('Contraseña',{exact:true}).fill(password);
    await page.getByRole('button',{name:'Ingresar',exact:true}).click();
    const black = page.getByRole('row').filter({hasText:'FARO-NEGRO'});
    const sellable = (row: typeof black) => row.locator('td[data-label="Vendible NEXORA"]');
    const review = page.getByRole('button',{name:'Revisar',exact:true});
    const confirm = page.getByRole('button',{name:'Confirmar carga',exact:true});
    const state = page.getByRole('combobox',{name:'Estado',exact:true});
    await expect(sellable(black)).toHaveText('7');
    await black.getByRole('button',{name:'Editar'}).click();
    await page.getByLabel('Precio PYG').fill('120000');
    await page.getByLabel('Grupo de variantes').fill('Faro');
    await page.getByLabel('Variante',{exact:true}).fill('Negro');
    await page.getByLabel('Descripción',{exact:true}).fill('Incluye cable');
    await page.getByLabel('Condiciones',{exact:true}).fill('Garantía de prueba');
    await state.selectOption('inactive');
    await review.click();
    const details = page.getByRole('button',{name:'Ayuda: Detalles de FARO-NEGRO'});
    await details.focus();
    await expect(page.getByRole('tooltip').filter({hasText:'Incluye cable'})).toBeVisible();
    await details.press('Escape');
    await expect(page.getByRole('tooltip').filter({hasText:'Incluye cable'})).toBeHidden();
    await confirm.click();
    await expect(black.getByText('Inactivo',{exact:true})).toBeVisible();
    await expect(sellable(black)).toHaveText('0');

    await page.setViewportSize({width:390,height:844});
    const stockHelp = page.getByRole('button',{name:'Ayuda: Vendible NEXORA'});
    await stockHelp.click();
    await expect(page.getByRole('tooltip').filter({hasText:'Excluye reservas'})).toBeVisible();
    await stockHelp.press('Escape');
    await expect(page.getByRole('tooltip').filter({hasText:'Excluye reservas'})).toBeHidden();
    await black.getByRole('button',{name:'Editar'}).click();
    await expect(page.getByLabel('Precio PYG')).toHaveValue('120000');
    await state.selectOption('active');
    await review.click();
    await confirm.click();
    await expect(sellable(black)).toHaveText('7');
    await expect(black.getByText('Negro',{exact:true})).toBeVisible();

    await page.getByRole('button',{name:'Importar Excel',exact:true}).click();
    async function upload(values: Array<Array<string | number>>) {
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(values),'Catálogo');
      await page.getByLabel('Planilla Excel').setInputFiles({name:'catalogo.xlsx',
        mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})});
      await review.click();
    }
    await upload([['SKU','Producto','Precio PYG'],['FARO-AZUL','Faro azul',1.5]]);
    await expect(page.getByRole('alert').filter({hasText:'el precio debe ser un entero'})).toBeVisible();
    await upload([
      ['SKU','Producto','Precio PYG','Grupo','Variante','Estado','Descripción','Condiciones'],
      ['FARO-AZUL','Faro portátil',130000,'Faro','Azul','Activo','Luz regulable','Garantía de prueba'],
    ]);
    await confirm.click();
    const blue = page.getByRole('row').filter({hasText:'FARO-AZUL'});
    await expect(sellable(blue)).toHaveText('0');
    await expect(blue.getByText('Azul',{exact:true})).toBeVisible();
    await expect(page.getByText('Faro portátil',{exact:true})).toHaveCount(1);
    await expect(blue.locator('td[data-label="Precio"]')).toContainText('130.000');
    await expect(sellable(black)).toHaveText('7');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({path:'.local/nx02-catalogo-movil.png',fullPage:true});
    await page.setViewportSize({width:1366,height:900});
    await page.screenshot({path:'.local/nx02-catalogo-escritorio.png',fullPage:true});
    expect(Number((await store.one('SELECT COUNT(*) AS n FROM inventory_orders'))!.n)).toBe(0);
  } finally {
    await new Promise<void>(resolve=>{
      server.close(()=>resolve());
      server.closeAllConnections();
    });
    await store.close();
  }
});
