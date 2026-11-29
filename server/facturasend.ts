import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ensure } from './errors.ts';

const digits = z.string().regex(/^\d{3}$/).refine(value => value !== '000');
const ruc = z.string().regex(/^\d{1,8}-\d$/);
const label = (max: number) => z.string().trim().min(1).max(max);
export const fiscalPaymentType = z.union([z.literal(1), z.literal(5)]);
const money = z.number().int().min(1).max(999_999_999_999);
const date = z.iso.date();

export const invoiceInput = z.object({
  clientId: z.uuid().nullable(),
  receiver: z.object({
    name: label(200), identity: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('RUC'), number: ruc, taxpayerType: z.union([z.literal(1), z.literal(2)]) }).strict(),
      z.object({ kind: z.literal('CI'), number: z.string().regex(/^\d{1,12}$/) }).strict(),
    ]),
  }).strict(),
  transaction: z.enum(['GOODS', 'SERVICES', 'MIXED']),
  presence: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(9)]),
  condition: z.discriminatedUnion('kind', [
    z.object({kind: z.literal('CASH'), paymentType: fiscalPaymentType}).strict(),
    z.object({kind: z.literal('CREDIT'), dueDate: date}).strict(),
  ]),
  lines: z.array(z.object({
    code: label(50), description: label(120), quantity: z.number().int().min(1).max(1_000_000),
    unitPrice: money, vatRate: z.union([z.literal(0), z.literal(5), z.literal(10)]),
    unit: z.number().int().positive().max(9999),
  }).strict()).min(1).max(201),
}).strict();

export type InvoiceInput = z.infer<typeof invoiceInput>;
export type FiscalConfig = {
  token: string; tenant: string; orgId: string; expectedRuc: string;
  establishment: string; point: string; firstNumber: number;
};
export type IssuerSnapshot = { ruc: string; name: string; timbrado: string; timbradoDate: string };
export type FiscalNumber = { id: string; establishment: string; point: string; number: number };
export type FiscalResult = { cdc: string; lotId: string | null; providerStatus: number | null; xml?: string };
export interface FiscalProvider {
  issuer(): Promise<IssuerSnapshot>;
  create(number: FiscalNumber, draft: InvoiceInput, issuedAt: string): Promise<FiscalResult>;
  find(number: FiscalNumber, cdc?: string): Promise<FiscalResult | null>;
  file(cdc: string, kind: 'xml' | 'pdf'): Promise<Buffer>;
}

export function fiscalConfig(env: NodeJS.ProcessEnv, orgId: string, requireOffline = true) {
  const blockers: string[] = [];
  if (env.NODE_ENV === 'production' || env.FACTURASEND_DEV_ORG_ID !== orgId)
    blockers.push('Configurá la organización autorizada de desarrollo.');
  const token = env.FACTURASEND_DEV_BEARER;
  if (!token || !/^[A-Za-z0-9._~+/-]+=*$/.test(token))
    blockers.push('Configurá el token Bearer completo en el servidor.');
  const tenant = env.FACTURASEND_DEV_TENANT;
  if (!tenant || !/^[a-z0-9_-]{1,80}$/.test(tenant))
    blockers.push('Configurá el tenant de FacturaSend de desarrollo.');
  const verifiedUntil = Date.parse(env.FACTURASEND_DEV_OFFLINE_VERIFIED_UNTIL ?? '');
  if (requireOffline && (!Number.isFinite(verifiedUntil) || verifiedUntil <= Date.now()))
    blockers.push('Verificá en consola que el tenant está desconectado de SIFEN.');
  const parsed = z.object({
    expectedRuc: ruc, establishment: digits, point: digits,
    firstNumber: z.number().int().min(1).max(9_999_999),
  }).safeParse({
    expectedRuc: env.FACTURASEND_DEV_ISSUER_RUC, establishment: env.FACTURASEND_DEV_ESTABLISHMENT,
    point: env.FACTURASEND_DEV_POINT, firstNumber: Number(env.FACTURASEND_DEV_FIRST_NUMBER),
  });
  if (!parsed.success) blockers.push('Configurá RUC del emisor, establecimiento, punto y número inicial de desarrollo.');
  const config: FiscalConfig | null = blockers.length === 0 && parsed.success && token && tenant
    ? { token, tenant, orgId, ...parsed.data } : null;
  return {config, blockers};
}

export function invoiceTotal(input: InvoiceInput) {
  const total = input.lines.reduce((sum, line) => sum + BigInt(line.quantity) * BigInt(line.unitPrice), 0n);
  ensure(total <= 999_999_999_999n, 'VALIDATION_ERROR', 'El total excede el máximo permitido.', 400);
  return Number(total);
}

export function localIssueTime(date: Date) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Asuncion', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(date).replace(' ', 'T');
}

export function invoicePayload(number: FiscalNumber, draft: InvoiceInput, issuedAt: string) {
  const {receiver, condition} = draft;
  const isRuc = receiver.identity.kind === 'RUC';
  const days = condition.kind === 'CREDIT'
    ? (Date.parse(condition.dueDate) - Date.parse(issuedAt.slice(0, 10))) / 86_400_000 : 0;
  ensure(condition.kind !== 'CREDIT' || days > 0, 'VALIDATION_ERROR', 'El vencimiento debe ser posterior a la emisión.', 400);
  return {
    tipoDocumento: 1, establecimiento: number.establishment, punto: number.point, numero: number.number,
    fecha: issuedAt, tipoEmision: 1, tipoTransaccion: draft.transaction === 'GOODS' ? 1 : draft.transaction === 'SERVICES' ? 2 : 3,
    tipoImpuesto: 1, moneda: 'PYG', observacion: 'NEXORA-' + number.id,
    cliente: {
      contribuyente: isRuc, razonSocial: receiver.name,
      tipoOperacion: receiver.identity.kind === 'RUC' && receiver.identity.taxpayerType === 2 ? 1 : 2, pais: 'PRY',
      codigo: createHash('sha256').update(receiver.identity.kind + ':' + receiver.identity.number).digest('hex').slice(0, 15),
      ...(receiver.identity.kind === 'RUC'
        ? {ruc: receiver.identity.number, tipoContribuyente: receiver.identity.taxpayerType}
        : {documentoTipo: 1, documentoNumero: receiver.identity.number}),
    },
    factura: {presencia: draft.presence},
    condicion: condition.kind === 'CASH'
      ? {tipo: 1, entregas: [{tipo: condition.paymentType, monto: invoiceTotal(draft), moneda: 'PYG'}]}
      : {tipo: 2, credito: {tipo: 1, plazo: days + ' días'}},
    items: draft.lines.map(line => ({
      codigo: line.code, descripcion: line.description, unidadMedida: line.unit, cantidad: line.quantity,
      precioUnitario: line.unitPrice, ivaTipo: line.vatRate ? 1 : 3, ivaProporcion: line.vatRate ? 100 : 0, iva: line.vatRate,
    })),
  };
}

const cdcSchema = z.string().regex(/^\d{44}$/);
const resultRow = z.object({
  cdc: cdcSchema,
  situacion: z.number().int().optional(),
  lote_id: z.number().int().positive().optional(),
});
const formatNumber = (number: FiscalNumber) =>
  [number.establishment, number.point, String(number.number).padStart(7, '0')].join('-');
export class ProviderRejected extends Error {}
const xmlSignature = /^\s*(?:<\?xml[^>]*>\s*)?<(?:[\w-]+:)?(?:rDE|DE)\b/;

export class FacturaSend implements FiscalProvider {
  readonly config: FiscalConfig;
  constructor(config: FiscalConfig) { this.config = config; }

  private async send(path: string, body?: unknown, credentials = true) {
    const response = await fetch('https://api.facturasend.com.py/' + this.config.tenant + path, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: {
        ...(credentials ? {Authorization: 'Bearer ' + this.config.token} : {}),
        ...(body === undefined ? {} : {'Content-Type': 'application/json; charset=utf-8'}),
      },
      ...(body === undefined ? {} : {body: JSON.stringify(body)}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('FacturaSend HTTP ' + response.status);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Respuesta vacía.');
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 4_000_000) throw new Error('Respuesta demasiado grande.');
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return Buffer.concat(chunks);
  }

  private async json(path: string, body?: unknown): Promise<unknown> {
    return JSON.parse((await this.send(path, body)).toString('utf8'));
  }

  async issuer() {
    const response = await this.json('/system/backend/params');
    const parsed = z.object({success: z.literal(true), result: z.object({params: z.object({
      ruc, razonSocial: label(300), timbradoNumero: z.string().regex(/^[1-9]\d{7}$/),
      timbradoFecha: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
      actividadesEconomicas: z.array(z.object({codigo: label(25), descripcion: label(300)})).min(1),
      establecimientos: z.array(z.object({codigo: digits, direccion: label(500), telefono: label(80),
        email: z.email(), departamento: z.number().int(), distrito: z.number().int(), ciudad: z.number().int()})).min(1),
    })})}).safeParse(response);
    ensure(parsed.success, 'FISCAL_REQUIREMENTS', 'Revisá RUC, timbrado, actividades y datos del establecimiento en FacturaSend.', 409);
    const issuer = parsed.data.result.params;
    const date = issuer.timbradoFecha.slice(0, 10);
    ensure(issuer.ruc === this.config.expectedRuc && issuer.establecimientos.some(row => row.codigo === this.config.establishment)
      && z.iso.date().safeParse(date).success && date > '1970-01-01' && date <= localIssueTime(new Date()).slice(0, 10),
      'FISCAL_REQUIREMENTS', 'El emisor, el establecimiento o la fecha de timbrado no coinciden con la configuración de desarrollo.', 409);
    return {ruc: issuer.ruc, name: issuer.razonSocial, timbrado: issuer.timbradoNumero, timbradoDate: date};
  }

  async create(number: FiscalNumber, draft: InvoiceInput, issuedAt: string) {
    const response = await this.json('/lote/create?draft=true&xml=true', [invoicePayload(number, draft, issuedAt)]);
    if (z.object({success: z.literal(false), errores: z.array(z.unknown()).min(1)}).safeParse(response).success)
      throw new ProviderRejected();
    const {result} = z.object({success: z.literal(true), result: z.object({
      loteId: z.number().int().positive(),
      deList: z.array(z.object({cdc: cdcSchema, numero: z.string(), xml: z.string().optional()})).length(1),
    })}).parse(response);
    const item = result.deList[0];
    if (item.numero !== formatNumber(number)) throw new Error('Número inesperado.');
    return {cdc: item.cdc, lotId: String(result.loteId), providerStatus: null,
      ...(item.xml && xmlSignature.test(item.xml) ? {xml: item.xml} : {})};
  }

  async find(number: FiscalNumber, cdc?: string) {
    const response = await this.json(cdc ? '/de/cdc/' + cdc
      : '/de/numero/1/' + number.establishment + '/' + number.point + '/' + String(number.number).padStart(7, '0'));
    if (cdc) {
      const {result:row} = z.object({success: z.literal(true), result: z.object({
        situacion: z.number().int(), is_conectado: z.number().int(), lote_id: z.number().int().nullable().optional(),
      })}).parse(response);
      if (row.situacion === 98) return null;
      if (row.is_conectado !== 0) throw new Error('El documento pertenece a otro ambiente.');
      return {cdc, lotId: row.lote_id ? String(row.lote_id) : null, providerStatus: row.situacion};
    }
    const {deList:candidates} = z.object({success: z.literal(true), deList: z.array(resultRow).max(20)}).parse(response);
    const matches: FiscalResult[] = [];
    for (const row of candidates) {
      if (row.situacion === 98) continue;
      const identified = await this.find(number, row.cdc);
      if (!identified) continue;
      const xml = (await this.file(row.cdc, 'xml')).toString('utf8');
      if (xml.includes('>NEXORA-' + number.id + '<')) {
        matches.push({...identified, xml});
      }
    }
    return matches.length === 1 ? matches[0] : null;
  }

  async file(cdc: string, kind: 'xml' | 'pdf') {
    cdcSchema.parse(cdc);
    const contents = kind === 'pdf' ? await this.send('/de/pdf', {cdcList: [{cdc}]})
      : await this.send('/de/xml/' + cdc, undefined, false);
    if (kind === 'pdf' ? contents.subarray(0, 5).toString() !== '%PDF-' : !xmlSignature.test(contents.toString('utf8')))
      throw new Error('Formato de archivo inesperado.');
    return contents;
  }
}
