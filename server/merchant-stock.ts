import { createHash, randomUUID } from 'node:crypto';
import * as XLSX from 'xlsx';
import { z } from 'zod';
import type { Actor } from './auth.ts';
import type { Database } from './database.ts';
import { ensure } from './errors.ts';
import { verifyProductCodes } from './product-codes.ts';

const catalogInput = z.object({
  pricePyg: z.number().int().min(0).max(1000000000).nullable().optional(),
  variantGroup: z.string().trim().min(1).max(120).nullable().optional(),
  variant: z.string().trim().min(1).max(120).nullable().optional(),
  description: z.string().trim().min(1).max(2000).nullable().optional(),
  saleTerms: z.string().trim().min(1).max(1000).nullable().optional(),
  active: z.boolean().optional(),
}).strict();
const rowSchema = z.object({
  sku: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(500).optional(),
  quantity: z.number().int().min(0).max(1000000000).nullable().optional(),
  catalog: catalogInput.optional(),
  expected: z.object({ id: z.uuid(), name: z.string(), revision: z.string().nullable(), updatedAt: z.string().optional() }).strict().optional(),
}).strict().refine(row => row.catalog === undefined || row.quantity === undefined,
  'Guardá las existencias desde Depósito propio.');
const batch = z.object({ rows: z.array(rowSchema).min(1).max(500) }).strict();
const confirm = batch.extend({ commandId: z.uuid(), token: z.string().length(64) });
type Input = z.infer<typeof rowSchema>;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export class MerchantStock {
  private store: Database;
  constructor(store: Database) { this.store = store; }

  private scope(actor: Actor) {
    ensure(actor.role === 'CUSTOMER' && actor.clientId, 'FORBIDDEN', 'Ingresá con una cuenta de comercio.', 403);
    return actor.clientId;
  }

  private async plan(actor: Actor, rows: Input[], lock = false) {
    const client = this.scope(actor);
    ensure(await this.store.one(`SELECT a.id FROM customer_accounts a JOIN clients c ON c.id=a.client_id AND c.org_id=a.org_id
      WHERE a.id=? AND a.org_id=? AND a.client_id=? AND a.enabled=1 AND c.archived_at IS NULL`, actor.id, actor.orgId, client),
      'FORBIDDEN', 'El acceso al depósito está suspendido o el comercio está archivado.', 403);
    const seen = new Set<string>();
    const planned = [];
    for (const [index, row] of rows.entries()) {
      const key = row.sku.toLowerCase();
      const label = 'Fila ' + (index + 1) + ' · ' + row.sku;
      ensure(!seen.has(key), 'VALIDATION_ERROR', label + ' está repetido.', 400);
      seen.add(key);
      const matches = await this.store.all(`SELECT p.id,p.sku,p.name,p.unit,p.active,p.price_pyg,p.variant_group,p.variant,p.description,p.sale_terms,
        p.updated_at,s.quantity,s.revision
        FROM inventory_products p LEFT JOIN merchant_stock s ON s.product_id=p.id AND s.client_id=p.client_id AND s.org_id=p.org_id
        WHERE p.org_id=? AND p.client_id=? AND lower(p.sku)=lower(?)` +
        (lock && this.store.kind === 'postgres' ? ' FOR UPDATE OF p' : ''), actor.orgId, client, row.sku);
      ensure(matches.length <= 1, 'VALIDATION_ERROR', label + ' coincide con varios productos.', 409);
      const old = matches[0];
      ensure(!row.expected || (old && row.expected.id === old.id && row.expected.name === old.name && row.expected.revision === old.revision
        && (row.expected.updatedAt === undefined || row.expected.updatedAt === old.updated_at)),
        'VERSION_CONFLICT', label + ' cambió. Actualizá la lista y revisá la edición.', 409);
      ensure(!old || old.active || row.quantity == null, 'INVALID_TRANSITION', label + ' está inactivo.', 409);
      ensure(old || row.name, 'VALIDATION_ERROR', label + ' necesita un nombre para crear el producto.', 400);
      ensure(row.quantity !== null || old?.quantity != null, 'NOT_FOUND', label + ' no tiene registro en tu depósito.', 404);
      if (!old) await verifyProductCodes(this.store, actor.orgId, client, '', row.sku, null);
      if (old && (row.quantity === null || (old.active && row.catalog?.active === false))) {
        const pending = await this.store.all("SELECT manifest FROM merchant_transfers WHERE org_id=? AND client_id=? AND state IN ('PREPARED','TRANSIT','DIFFERENCE')",actor.orgId,client);
        ensure(!pending.some(t=>JSON.parse(t.manifest).some((i:{productId:string})=>i.productId===old.id)),
          'INVALID_TRANSITION','El producto tiene un traslado pendiente.',409);
      }
      const before = old?.quantity ?? null;
      const after = row.quantity === undefined ? before : row.quantity;
      const name = row.name ?? String(old.name);
      const previousCatalog = {
        pricePyg: old?.price_pyg ?? null, variantGroup: old?.variant_group ?? null, variant: old?.variant ?? null,
        description: old?.description ?? null, saleTerms: old?.sale_terms ?? null, active: old ? Boolean(old.active) : true,
      };
      const catalog = {...previousCatalog, ...row.catalog};
      ensure((catalog.variantGroup === null) === (catalog.variant === null), 'VALIDATION_ERROR',
        label + ' necesita grupo y variante juntos.', 400);
      const catalogChanged = Object.keys(catalog).some(key => catalog[key as keyof typeof catalog] !== previousCatalog[key as keyof typeof catalog]);
      planned.push({ id: old?.id ?? null, sku: old?.sku ?? row.sku, name, previousName: old?.name ?? null,
        unit: old?.unit ?? 'unidad', before, after, revision: old?.revision ?? null, updatedAt: old?.updated_at ?? null,
        catalog, previousCatalog, catalogChanged, changed: !old || old.name !== name || catalogChanged || before !== after });
    }
    return planned;
  }

  async workbook(actor: Actor, input: unknown) {
    const client = this.scope(actor);
    const { q, stock } = z.object({q:z.string().trim().max(200).default(''),stock:z.enum(['all','positive','zero']).default('all')}).parse(input);
    const term = '%' + q.toLowerCase() + '%';
    const quantity = {all:'',positive:' AND s.quantity>0',zero:' AND s.quantity=0'}[stock];
    const rows = await this.store.all(`SELECT p.sku,p.name,s.quantity FROM merchant_stock s
      JOIN inventory_products p ON p.id=s.product_id AND p.org_id=s.org_id AND p.client_id=s.client_id
      WHERE s.org_id=? AND s.client_id=? AND (lower(p.sku) LIKE ? OR lower(p.name) LIKE ? OR lower(p.barcode) LIKE ?)` +
      quantity + ' ORDER BY p.name,p.id', actor.orgId, client, term, term, term);
    const sheet = XLSX.utils.aoa_to_sheet([['SKU','Producto','Cantidad'],...rows.map(row=>[row.sku,row.name,row.quantity])]);
    sheet['!cols'] = [{wch:24},{wch:44},{wch:16}];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,sheet,'Depósito propio');
    return XLSX.write(book,{type:'buffer',bookType:'xlsx',compression:true}) as Buffer;
  }

  async preview(actor: Actor, input: unknown) {
    const { rows } = batch.parse(input);
    const changes = await this.plan(actor, rows);
    return { changes, token: digest([actor.orgId, actor.clientId, actor.id, changes]) };
  }

  async save(actor: Actor, input: unknown) {
    const client = this.scope(actor);
    const { rows, commandId, token } = confirm.parse(input);
    const signature = digest({ rows, token });
    return this.store.transaction(async () => {
      const keys = [actor.orgId, client, actor.id, commandId];
      const previous = await this.store.one('SELECT digest,changes_json FROM merchant_commands WHERE org_id=? AND client_id=? AND actor_id=? AND command_id=?', ...keys);
      if (previous) {
        ensure(previous.digest === signature, 'VERSION_CONFLICT', 'La confirmación corresponde a otra carga.');
        return { count: JSON.parse(previous.changes_json).length };
      }
      const changes = await this.plan(actor, rows, true);
      ensure(digest([actor.orgId, client, actor.id, changes]) === token, 'VERSION_CONFLICT', 'El catálogo o el stock cambió. Volvé a revisar la carga.', 409);
      const applied = changes.filter(row => row.changed);
      const time = new Date().toISOString();
      for (const row of applied) {
        const id = row.id ?? randomUUID();
        const { pricePyg, variantGroup, variant, description, saleTerms, active } = row.catalog;
        if (!row.id) {
          await this.store.run(`INSERT INTO inventory_products(id,org_id,client_id,sku,name,tracking,unit,active,created_at,updated_at,
            price_pyg,variant_group,variant,description,sale_terms) VALUES(?,?,?,?,?,'QUANTITY',?,?,?,?,?,?,?,?,?)`,
          id, actor.orgId, client, row.sku, row.name, row.unit, Number(active), time, time, pricePyg, variantGroup, variant, description, saleTerms);
        } else if (row.name !== row.previousName || row.catalogChanged) {
          await this.store.run(`UPDATE inventory_products SET name=?,active=?,price_pyg=?,variant_group=?,variant=?,description=?,sale_terms=?,updated_at=?
            WHERE org_id=? AND client_id=? AND id=?`, row.name, Number(active), pricePyg, variantGroup, variant, description, saleTerms,
          time, actor.orgId, client, id);
        }
        if (row.before === row.after) continue;
        if (row.after === null) {
          await this.store.run('DELETE FROM merchant_stock WHERE org_id=? AND client_id=? AND product_id=?', actor.orgId, client, id);
        } else {
          await this.store.run(`INSERT INTO merchant_stock(org_id,client_id,product_id,quantity,revision) VALUES(?,?,?,?,?)
            ON CONFLICT(product_id) DO UPDATE SET quantity=excluded.quantity,revision=excluded.revision`, actor.orgId, client, id, row.after, commandId);
        }
      }
      await this.store.run('INSERT INTO merchant_commands(org_id,client_id,actor_id,command_id,digest,changes_json,created_at) VALUES(?,?,?,?,?,?,?)',
        ...keys, signature, JSON.stringify(applied), time);
      return { count: applied.length };
    });
  }
}
