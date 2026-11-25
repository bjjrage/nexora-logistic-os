import * as XLSX from 'xlsx';
import type { MerchantRow } from './MerchantEditor';

const catalogHeaders = ['SKU', 'Producto', 'Precio PYG', 'Grupo', 'Variante', 'Estado', 'Descripción', 'Condiciones'];

export function downloadTemplate(own: boolean) {
  const sheet = XLSX.utils.aoa_to_sheet([own ? ['SKU', 'Producto', 'Cantidad'] : catalogHeaders]);
  sheet['!cols'] = (own ? [22,42,18] : [22,42,18,24,24,14,44,44]).map(wch => ({wch}));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, own ? 'Depósito propio' : 'Catálogo');
  XLSX.writeFile(book, own ? 'Inventario-propio.xlsx' : 'Catalogo.xlsx');
}

export async function readSheet(file: File, own: boolean): Promise<MerchantRow[]> {
  if (!/\.xlsx$/i.test(file.name) || file.size > 4 * 1024 * 1024) throw Error('Elegí un archivo .xlsx de hasta 4 MB.');
  const book = XLSX.read(await file.arrayBuffer(), { type: 'array', sheetRows: 502, sheets: 0 });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet?.['!ref']) throw Error('La primera hoja está vacía.');
  const range = XLSX.utils.decode_range(sheet['!fullref'] ?? sheet['!ref']);
  if (range.e.r > 500 || range.e.c > 99) throw Error('La primera hoja admite 500 filas de datos y 100 columnas.');
  const values = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: '', blankrows: true });
  const headers = values[0].map(value => String(value).trim().toLowerCase());
  const sku = headers.indexOf('sku'), name = headers.findIndex(h => ['nombre','producto'].includes(h));
  const quantity = headers.indexOf('cantidad');
  const [priceColumn, groupColumn, variantColumn, stateColumn, descriptionColumn, termsColumn] =
    catalogHeaders.slice(2).map(header => headers.indexOf(header.toLowerCase()));
  if (sku < 0 || (own ? quantity < 0 : name < 0)) throw Error(own ? 'La planilla requiere SKU y Cantidad.' : 'La planilla requiere SKU y Producto.');
  if (!own && quantity >= 0) throw Error('Para cargar cantidades, importá esta planilla desde Depósito propio.');
  const rows: MerchantRow[] = [];
  const seen = new Set<string>();
  for (const [index, cells] of values.slice(1).entries()) {
    if (!cells.some(cell => String(cell).trim())) continue;
    const line = 'Fila ' + (index + 2) + ' · ';
    const cellAt = (column: number) => column < 0 ? undefined :
      sheet[XLSX.utils.encode_cell({r:range.s.r + index + 1,c:range.s.c + column})];
    const textAt = (column: number) => String(cells[column] ?? '').trim();
    const fields = own ? [sku,name,quantity] : [sku,name,priceColumn,groupColumn,variantColumn,stateColumn,descriptionColumn,termsColumn];
    if (fields.some(column => cellAt(column)?.f)) throw Error(line + 'pegá valores en lugar de fórmulas.');
    const code = String(cells[sku] ?? '').trim();
    if (!code || code.length > 100) throw Error(line + 'revisá el SKU.');
    if (seen.has(code.toLowerCase())) throw Error(line + 'SKU repetido: ' + code);
    seen.add(code.toLowerCase());
    const product = String(cells[name] ?? '').trim();
    if (product.length > 500) throw Error(line + 'el nombre supera 500 caracteres.');
    const row: MerchantRow = { sku: code, ...(product ? { name: product } : {}) };
    if (own) {
      const raw = String(cellAt(quantity)?.v ?? '').trim();
      if (!/^\d+$/.test(raw) || Number(raw) > 1000000000) throw Error(line + 'la cantidad debe ser un entero entre 0 y 1.000.000.000.');
      row.quantity = Number(raw);
    } else {
      const rawPrice = String(cellAt(priceColumn)?.v ?? '').trim();
      if (rawPrice && (!/^\d+$/.test(rawPrice) || Number(rawPrice) > 1000000000))
        throw Error(line + 'el precio debe ser un entero en guaraníes entre 0 y 1.000.000.000.');
      const state = textAt(stateColumn).toLowerCase();
      if (state && state !== 'activo' && state !== 'inactivo') throw Error(line + 'el estado debe ser Activo o Inactivo.');
      const variantGroup = textAt(groupColumn), variant = textAt(variantColumn);
      const description = textAt(descriptionColumn), saleTerms = textAt(termsColumn);
      row.catalog = {
        ...(rawPrice ? {pricePyg:Number(rawPrice)} : {}),
        ...(variantGroup ? {variantGroup} : {}),
        ...(variant ? {variant} : {}),
        ...(state ? {active:state === 'activo'} : {}),
        ...(description ? {description} : {}),
        ...(saleTerms ? {saleTerms} : {}),
      };
    }
    rows.push(row);
  }
  if (!rows.length) throw Error('Agregá al menos un producto a la planilla.');
  return rows;
}
