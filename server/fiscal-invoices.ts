import type { Express, Request } from 'express';
import { z } from 'zod';
import type { Database, Row } from './database.ts';
import { authorize, type Actor } from './auth.ts';
import { DomainError, ensure } from './errors.ts';
import type { Sales } from './sales.ts';
import type { SalesActor } from './sales-config.ts';
import {
  FacturaSend, ProviderRejected, fiscalConfig, fiscalPaymentType, invoiceInput, invoicePayload, invoiceTotal, localIssueTime,
  type FiscalConfig, type FiscalNumber, type FiscalProvider, type FiscalResult,
} from './facturasend.ts';

const fiscalSaleInput = z.object({
  receiver: invoiceInput.shape.receiver.shape.identity,
  presence: invoiceInput.shape.presence,
  lines: z.array(z.object({productId:z.uuid(), vatRate:z.union([z.literal(0),z.literal(5),z.literal(10)]),
    unit:z.number().int().positive().max(9999)}).strict()).min(1).max(200),
  freight: z.object({vatRate:z.union([z.literal(0),z.literal(5),z.literal(10)]),unit:z.number().int().positive().max(9999)}).strict().nullable(),
  paymentType: fiscalPaymentType,
}).strict();
type Origin = 'MANUAL' | 'PANEL_SALE' | 'INTERNAL_SALE';
const uuid = z.uuid();
const seconds = 1000;
const displayNumber = (row: Row) => row.number
  ? [row.establishment, row.point, String(row.number).padStart(7, '0')].join('-') : null;
const publicStatus = (row: Row) => row.state === 'SUBMITTING'
  && Date.now() - Date.parse(row.updated_at) >= 20 * seconds ? 'UNCERTAIN' : row.state;

function view(row: Row) {
  return {
    id: row.id, revision: row.revision, state: publicStatus(row), environment: row.environment,
    origin: row.origin, saleId: row.sale_id, total: row.total, number: displayNumber(row),
    data: JSON.parse(row.data), issuer: row.issuer_data ? JSON.parse(row.issuer_data) : null,
    cdc: row.cdc, lotId: row.lot_id, providerStatus: row.provider_status, issuedAt: row.issue_date,
    files: {xml: Boolean(row.xml), pdf: Boolean(row.pdf)}, hasProviderDocument: Boolean(row.cdc),
  };
}

function upstreamError() {
  return new DomainError('FISCAL_PROVIDER', 'FacturaSend no respondió como se esperaba. Revisá la conexión e intentá consultar nuevamente.', 502);
}

export class FiscalInvoices {
  private readonly db: Database;
  private readonly sales: Sales;
  private readonly providerFactory: (config: FiscalConfig) => FiscalProvider;

  constructor(db: Database, sales: Sales, providerFactory = (config: FiscalConfig):FiscalProvider => new FacturaSend(config)) {
    this.db = db;
    this.sales = sales;
    this.providerFactory = providerFactory;
  }

  private config(orgId: string, requireOffline = true) {
    const status = fiscalConfig(process.env, orgId, requireOffline);
    ensure(status.config, 'FISCAL_REQUIREMENTS', status.blockers.join(' '), 409);
    return status.config;
  }

  private async row(orgId: string, id: string) {
    const row = await this.db.one('SELECT * FROM fiscal_invoices WHERE org_id=? AND id=?', orgId, id);
    ensure(row, 'NOT_FOUND', 'Factura de desarrollo no encontrada.', 404);
    return row;
  }

  async list(actor: Actor, offset: number) {
    authorize(actor, ['ADMIN']);
    const rows = await this.db.all(`SELECT id,revision,state,environment,origin,sale_id,total,data,issuer_data,cdc,lot_id,provider_status,
      issue_date,number,establishment,point,updated_at,CASE WHEN xml IS NULL THEN NULL ELSE '1' END AS xml,
      CASE WHEN pdf IS NULL THEN NULL ELSE '1' END AS pdf FROM fiscal_invoices
      WHERE org_id=? ORDER BY created_at DESC,id LIMIT 51 OFFSET ?`, actor.orgId, offset);
    return {items: rows.slice(0, 50).map(view), hasMore: rows.length > 50, blockers: fiscalConfig(process.env, actor.orgId).blockers, salesAvailable: true};
  }

  async read(actor: Actor, id: string) {
    authorize(actor, ['ADMIN']);
    return view(await this.row(actor.orgId, id));
  }

  async manual(actor: Actor, id: string, revision: number, raw: unknown) {
    authorize(actor, ['ADMIN']);
    const data = invoiceInput.parse(raw);
    return this.save(actor.orgId, actor.id, id, revision, data, 'MANUAL');
  }

  private async checkManualGoods(orgId: string, data: ReturnType<typeof invoiceInput.parse>) {
    if (data.transaction === 'SERVICES') return;
    const codes = data.lines.map(line => line.code.toLowerCase());
    const inventory = await this.db.one(`SELECT id FROM inventory_products WHERE org_id=?
      ${data.clientId ? 'AND client_id=?' : ''} AND lower(sku) IN (${codes.map(() => '?').join(',')}) LIMIT 1`,
      orgId, ...(data.clientId ? [data.clientId] : []), ...codes);
    ensure(!inventory, 'FISCAL_REQUIREMENTS', 'Para mercadería de inventario, usá una venta confirmada.', 409);
  }

  private async save(orgId: string, principalId: string, id: string, revision: number, raw: unknown, origin: Origin, saleId?: string) {
    const data = invoiceInput.parse(raw);
    const total = invoiceTotal(data);
    const snapshot = JSON.stringify(data);
    return this.db.transaction(async () => {
      if (saleId) {
        const previous = await this.db.one('SELECT * FROM fiscal_invoices WHERE org_id=? AND sale_id=?', orgId, saleId);
        if (previous) {
          ensure(previous.client_id === data.clientId, 'FORBIDDEN', 'La venta pertenece a otro comercio.', 403);
          return view(previous);
        }
      }
      if (origin === 'MANUAL') await this.checkManualGoods(orgId, data);
      if (data.clientId) {
        ensure(await this.db.one('SELECT id FROM clients WHERE org_id=? AND id=?', orgId, data.clientId),
          'NOT_FOUND', 'Comercio no encontrado.', 404);
      }
      const old = await this.db.one('SELECT * FROM fiscal_invoices WHERE org_id=? AND id=?', orgId, id);
      if (old) {
        ensure(old.origin === 'MANUAL' && origin === 'MANUAL' && old.state === 'DRAFT', 'INVALID_TRANSITION', 'La factura ya no se puede editar.', 409);
        if (old.data === snapshot) return view(old);
        ensure(old.revision === revision, 'VERSION_CONFLICT', 'La factura cambió. Volvé a abrirla.', 409);
        await this.db.run('UPDATE fiscal_invoices SET client_id=?,data=?,total=?,revision=revision+1,updated_at=? WHERE org_id=? AND id=?',
          data.clientId, snapshot, total, new Date().toISOString(), orgId, id);
      } else {
        ensure(revision === 0, 'NOT_FOUND', 'Borrador no encontrado.', 404);
        const now = new Date().toISOString();
        await this.db.run(`INSERT INTO fiscal_invoices (id,org_id,client_id,sale_id,origin,created_by,data,total,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?)`, id, orgId, data.clientId, saleId ?? null, origin, principalId, snapshot, total, now, now);
      }
      return view(await this.row(orgId, id));
    });
  }

  private async confirmedSale(actor: SalesActor, saleId: string) {
    const sale = await this.sales.get(actor, saleId);
    ensure(sale.state === 'CONFIRMED' && sale.paymentState === 'VERIFIED',
      'INVALID_TRANSITION', 'La venta debe estar confirmada y el pago verificado en Ventas.', 409);
    return sale;
  }

  async setSaleData(actor: Actor, saleId: string, raw: unknown) {
    authorize(actor, ['ADMIN']);
    const input = fiscalSaleInput.parse(raw);
    return this.db.transaction(async () => {
      const sale = await this.confirmedSale(actor, saleId);
      const current = await this.db.one('SELECT id FROM fiscal_invoices WHERE org_id=? AND sale_id=?', actor.orgId, sale.id);
      ensure(!current, 'INVALID_TRANSITION', 'La venta ya tiene una factura con datos fiscales congelados.', 409);
      const ids = new Set(input.lines.map(line=>line.productId));
      ensure(ids.size === input.lines.length && ids.size === sale.lines.length
        && sale.lines.every(line=>ids.has(line.productId)) && Boolean(input.freight) === (sale.freightPyg > 0),
      'VALIDATION_ERROR', 'Revisá el IVA y la unidad de cada producto y del flete.', 400);
      await this.db.run(`INSERT INTO fiscal_sale_data (org_id,client_id,sale_id,data,recorded_by,recorded_at)
        VALUES(?,?,?,?,?,?) ON CONFLICT(org_id,sale_id) DO UPDATE SET data=excluded.data,recorded_by=excluded.recorded_by,recorded_at=excluded.recorded_at`,
      actor.orgId,sale.clientId,sale.id,JSON.stringify(input),actor.id,new Date().toISOString());
      return {saleId:sale.id};
    });
  }

  private async prepareSale(actor: SalesActor, saleId: string, origin: 'PANEL_SALE' | 'INTERNAL_SALE') {
    return this.db.transaction(async () => {
      const previous = await this.db.one(`SELECT * FROM fiscal_invoices WHERE org_id=? AND sale_id=?
        ${actor.integration ? 'AND client_id=?' : ''}`, actor.orgId, saleId, ...(actor.integration ? [actor.clientId!] : []));
      if (previous) return view(previous);
      const sale = await this.confirmedSale(actor, saleId);
      const saved = await this.db.one('SELECT data FROM fiscal_sale_data WHERE org_id=? AND client_id=? AND sale_id=?',
        actor.orgId, sale.clientId, sale.id);
      ensure(saved, 'FISCAL_SALE_DATA_REQUIRED', 'Faltan identificación fiscal, IVA, unidades o condición de esta venta.', 409);
      const fiscal = fiscalSaleInput.parse(JSON.parse(saved.data));
      const lines = sale.lines.map(line => {
        const tax = fiscal.lines.find(item => item.productId === line.productId);
        ensure(tax, 'FISCAL_SALE_DATA_REQUIRED', 'Faltan datos fiscales de un producto de la venta.', 409);
        return {code:line.sku,description:line.name,quantity:line.quantity,unitPrice:line.pricePyg,
          vatRate:tax.vatRate,unit:tax.unit};
      });
      if (sale.freightPyg > 0) {
        ensure(fiscal.freight, 'FISCAL_SALE_DATA_REQUIRED', 'Faltan datos fiscales del flete.', 409);
        lines.push({code:'FLETE',description:'Entrega',quantity:1,unitPrice:sale.freightPyg,...fiscal.freight});
      }
      const snapshot = invoiceInput.parse({
        clientId:sale.clientId,receiver:{name:sale.buyerName,identity:fiscal.receiver},presence:fiscal.presence,
        transaction:sale.freightPyg ? 'MIXED' : 'GOODS',condition:{kind:'CASH',paymentType:fiscal.paymentType},
        lines,
      });
      ensure(invoiceTotal(snapshot) === sale.totalPyg, 'FISCAL_SALE_DATA_REQUIRED', 'El total fiscal difiere del importe acreditado.', 409);
      return this.save(actor.orgId,actor.id,crypto.randomUUID(),0,snapshot,origin,sale.id);
    });
  }

  async panelSale(actor: Actor, saleId: string) {
    authorize(actor, ['ADMIN']);
    return this.prepareSale(actor, saleId, 'PANEL_SALE');
  }

  async issueSale(actor: SalesActor, saleId: string) {
    ensure(actor.integration?.kind === 'FISCAL' && actor.role === 'OPERATIONS' && actor.clientId,
      'FORBIDDEN', 'Comando fiscal no autorizado.', 403);
    const prepared = await this.prepareSale(actor, saleId, 'INTERNAL_SALE');
    const result = await this.issue(actor.orgId, prepared.id, prepared.revision, actor.id);
    const {id, state, number, cdc, lotId} = result;
    return {id, saleId, state, number, cdc, lotId};
  }

  async panelIssue(actor: Actor, id: string, revision: number) {
    authorize(actor, ['ADMIN']);
    return this.issue(actor.orgId, id, revision, actor.id);
  }

  private identity(row: Row, config: FiscalConfig): FiscalNumber {
    ensure(row.issuer_scope === config.expectedRuc && row.provider_tenant === config.tenant,
      'FISCAL_REQUIREMENTS', 'La factura pertenece a otro emisor de desarrollo.', 409);
    return {id: row.id, establishment: row.establishment, point: row.point, number: row.number};
  }

  private async issue(orgId: string, id: string, revision: number, principalId: string) {
    const existing = await this.row(orgId, id);
    if (existing.state !== 'DRAFT') return view(existing);
    ensure(existing.revision === revision, 'VERSION_CONFLICT', 'La factura cambió. Volvé a revisarla.', 409);
    const config = this.config(orgId);
    const provider = this.providerFactory(config);
    const issuer = await provider.issuer().catch(error => { throw error instanceof DomainError ? error : upstreamError(); });
    const request = await this.db.transaction(async () => {
      const row = await this.row(orgId, id);
      if (row.state !== 'DRAFT') return {row};
      ensure(row.revision === revision, 'VERSION_CONFLICT', 'La factura cambió. Volvé a revisarla.', 409);
      if (row.sale_id) {
        const sale = await this.db.one('SELECT state,payment_state FROM sales WHERE org_id=? AND client_id=? AND id=?',orgId,row.client_id,row.sale_id);
        ensure(sale?.state === 'CONFIRMED' && sale.payment_state === 'VERIFIED','INVALID_TRANSITION','La venta ya no está habilitada para facturar.',409);
      }
      const data = invoiceInput.parse(JSON.parse(row.data));
      if (row.origin === 'MANUAL') await this.checkManualGoods(orgId, data);
      const scope = issuer.ruc;
      const sequence = await this.db.one(`INSERT INTO fiscal_invoice_sequences
        (environment,issuer_scope,document_type,establishment,point,last_number) VALUES('DEVELOPMENT',?,1,?,?,?)
        ON CONFLICT(environment,issuer_scope,document_type,establishment,point) DO UPDATE
        SET last_number=fiscal_invoice_sequences.last_number+1
        WHERE fiscal_invoice_sequences.last_number<9999999 RETURNING last_number`,
        scope, config.establishment, config.point, config.firstNumber);
      ensure(sequence, 'FISCAL_REQUIREMENTS', 'Se agotó la numeración de desarrollo.', 409);
      const number = {id, establishment: config.establishment, point: config.point, number: sequence.last_number};
      const issuedAt = localIssueTime(new Date());
      invoicePayload(number, data, issuedAt);
      const now = new Date().toISOString();
      await this.db.run(`UPDATE fiscal_invoices SET state='SUBMITTING',issuer_scope=?,provider_tenant=?,issuer_data=?,establishment=?,point=?,
        number=?,issue_date=?,issued_by=?,updated_at=?,revision=revision+1 WHERE org_id=? AND id=?`,
        scope, config.tenant, JSON.stringify(issuer), number.establishment, number.point, number.number, issuedAt, principalId, now, orgId, id);
      return {data, number, issuedAt};
    });
    if ('row' in request && request.row) return view(request.row);
    if (!request.data || !request.number || !request.issuedAt) throw new Error('Solicitud fiscal incompleta.');
    let result: FiscalResult;
    try {
      result = await provider.create(request.number, request.data, request.issuedAt);
    } catch (error) {
      await this.db.run(`UPDATE fiscal_invoices SET state=?,updated_at=?,revision=revision+1
        WHERE org_id=? AND id=? AND state='SUBMITTING'`, error instanceof ProviderRejected ? 'REJECTED' : 'UNCERTAIN',
        new Date().toISOString(), orgId, id);
      return view(await this.row(orgId, id));
    }
    await this.saveResult(orgId, id, result);
    return view(await this.row(orgId, id));
  }

  private saveResult(orgId: string, id: string, result: FiscalResult) {
    return this.db.run(`UPDATE fiscal_invoices SET state='GENERATED',cdc=?,lot_id=COALESCE(?,lot_id),
      provider_status=COALESCE(?,provider_status),xml=COALESCE(?,xml),updated_at=?,revision=revision+1
      WHERE org_id=? AND id=? AND state IN ('SUBMITTING','UNCERTAIN','GENERATED') AND (cdc IS NULL OR cdc=?)`,
      result.cdc, result.lotId, result.providerStatus, result.xml ?? null, new Date().toISOString(), orgId, id, result.cdc);
  }

  async reconcile(actor: Actor, id: string) {
    authorize(actor, ['ADMIN']);
    const row = await this.row(actor.orgId, id);
    const state = publicStatus(row);
    ensure(state === 'UNCERTAIN' || state === 'GENERATED', 'INVALID_TRANSITION', 'La factura aún no está disponible para consultar.', 409);
    const config = this.config(actor.orgId,false);
    const number = this.identity(row, config);
    const result = await this.providerFactory(config).find(number, row.cdc ?? undefined).catch(() => { throw upstreamError(); });
    if (result) await this.saveResult(actor.orgId, id, result);
    else if (state === 'UNCERTAIN') {
      await this.db.run(`UPDATE fiscal_invoices SET state='UNCERTAIN',updated_at=?,revision=revision+1
        WHERE org_id=? AND id=? AND state='SUBMITTING'`, new Date().toISOString(), actor.orgId, id);
    }
    return view(await this.row(actor.orgId, id));
  }

  async download(actor: Actor, id: string, kind: 'xml' | 'pdf') {
    authorize(actor, ['ADMIN']);
    const row = await this.row(actor.orgId, id);
    ensure(row.state === 'GENERATED' && row.cdc, 'NOT_FOUND', 'El archivo aún no está disponible.', 404);
    if (row[kind]) return Buffer.from(row[kind], kind === 'pdf' ? 'base64' : 'utf8');
    const config = this.config(actor.orgId,false);
    this.identity(row, config);
    const contents = await this.providerFactory(config).file(row.cdc, kind).catch(() => { throw upstreamError(); });
    const sql = kind === 'pdf' ? 'UPDATE fiscal_invoices SET pdf=? WHERE org_id=? AND id=? AND cdc=?'
      : 'UPDATE fiscal_invoices SET xml=? WHERE org_id=? AND id=? AND cdc=?';
    await this.db.run(sql, contents.toString(kind === 'pdf' ? 'base64' : 'utf8'), actor.orgId, id, row.cdc);
    return contents;
  }
}

export function installFiscalInvoiceRoutes(app: Express, fiscal: FiscalInvoices, auth: (req: Request) => Promise<Actor>) {
  const base = '/api/billing/fiscal';
  const id = (req: Request) => uuid.parse(req.params.id);
  const revision = z.number().int().min(0);
  app.get(base, async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await fiscal.list(await auth(req), z.coerce.number().int().min(0).max(1_000_000).parse(req.query.offset ?? 0)));
  });
  app.get(base + '/:id', async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await fiscal.read(await auth(req), id(req)));
  });
  app.post(base + '/sale', async (req, res) => {
    const actor = await auth(req);
    const body = z.object({saleId: uuid}).strict().parse(req.body);
    res.json(await fiscal.panelSale(actor, body.saleId));
  });
  app.post(base + '/sale/:id/data', async (req, res) => {
    res.json(await fiscal.setSaleData(await auth(req), id(req), req.body));
  });
  app.post(base + '/:id', async (req, res) => {
    const actor = await auth(req);
    const body = z.object({revision, data: invoiceInput}).strict().parse(req.body);
    res.json(await fiscal.manual(actor, id(req), body.revision, body.data));
  });
  app.post(base + '/:id/issue', async (req, res) => {
    const actor = await auth(req);
    const body = z.object({revision: revision.min(1)}).strict().parse(req.body);
    res.json(await fiscal.panelIssue(actor, id(req), body.revision));
  });
  app.post(base + '/:id/reconcile', async (req, res) => {
    res.json(await fiscal.reconcile(await auth(req), id(req)));
  });
  app.get(base + '/:id/files/:kind', async (req, res) => {
    const actor = await auth(req);
    const kind = z.enum(['xml', 'pdf']).parse(req.params.kind);
    const invoice = id(req);
    const file = await fiscal.download(actor, invoice, kind);
    res.set({'Cache-Control': 'private, no-store', 'Content-Type': kind === 'xml' ? 'application/xml' : 'application/pdf',
      'Content-Disposition': 'attachment; filename="factura-desarrollo-' + invoice + '.' + kind + '"',
      'X-Content-Type-Options': 'nosniff'}).send(file);
  });
}
