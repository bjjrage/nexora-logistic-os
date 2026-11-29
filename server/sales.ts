import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { authorize, type Actor, type Role } from './auth.ts';
import type { Database, Row, SqlValue } from './database.ts';
import { Logistics } from './domain.ts';
import { ensure } from './errors.ts';
import { Inventory } from './inventory.ts';
import { salesPolicy, zoneCode, type SalesActor } from './sales-config.ts';

const staff: Role[] = ['ADMIN','OPERATIONS'];
const commandId = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const quoteInput = z.object({
  commandId, sourceRef:text(160),
  buyerName:text(500), buyerPhone:text(80), destination:text(500), coverageZone:zoneCode,
  deliveryDate:z.iso.date(), windowStart:time.optional(), windowEnd:time.optional(),
  lines:z.array(z.object({sku:text(100),quantity:z.number().int().min(1).max(200)}).strict()).min(1).max(200),
}).strict().superRefine((value,ctx) => {
  if (value.lines.reduce((sum,line)=>sum + line.quantity,0)>200)
    ctx.addIssue({code:'custom',path:['lines'],message:'Un pedido admite hasta 200 unidades.'});
  if (Boolean(value.windowStart)!==Boolean(value.windowEnd) || value.windowStart && value.windowEnd && value.windowStart>=value.windowEnd)
    ctx.addIssue({code:'custom',path:['windowEnd'],message:'Indicá una ventana completa, en orden.'});
});
const confirmInput = z.object({commandId, accepted:z.literal(true), confirmationRef:text(500), totalPyg:z.number().safe().nonnegative()}).strict();
const paymentInput = z.object({commandId, reference:text(160), currency:z.literal('PYG'), amountPyg:z.number().safe().positive()}).strict();
const cancelInput = z.object({commandId, reason:text(500)}).strict();
type SaleLine = {productId:string;sku:string;name:string;quantity:number;pricePyg:number};

export class Sales {
  private store: Database;
  private clock: () => Date;
  private logistics: Logistics;
  private inventory: Inventory;
  constructor(store: Database, clock: () => Date = () => new Date()) {
    this.store = store;
    this.clock = clock;
    this.logistics = new Logistics(store);
    this.inventory = new Inventory(store);
  }

  private async row(actor: SalesActor, id: string) {
    const client = actor.role === 'CUSTOMER' || actor.integration !== undefined;
    const result = await this.store.one(`SELECT s.*,c.name AS client_name,o.status AS operational_state
      FROM sales s JOIN clients c ON c.org_id=s.org_id AND c.id=s.client_id
      LEFT JOIN inventory_orders o ON o.org_id=s.org_id AND o.id=s.order_id
      WHERE s.org_id=? AND s.id=? ${client ? 'AND s.client_id=?' : ''}`, actor.orgId, id, ...(client ? [actor.clientId ?? ''] : []));
    ensure(result,'NOT_FOUND','Venta no encontrada.',404);
    return result;
  }

  private view(row: Row, customer: boolean) {
    return {
      id:row.id, clientId:row.client_id, clientName:row.client_name, buyerName:row.buyer_name, destination:row.destination,
      coverageZone:row.coverage_zone, deliveryDate:row.delivery_date, windowStart:row.window_start, windowEnd:row.window_end,
      lines:JSON.parse(row.lines_json) as SaleLine[], freightPyg:row.freight_pyg, totalPyg:row.total_pyg, currency:'PYG',
      state:row.state, paymentState:row.payment_state, expiresAt:row.expires_at, paidAt:row.paid_at,
      orderId:row.order_id, operationalState:row.operational_state, updatedAt:row.updated_at,
      ...(customer ? {} : {buyerPhone:row.buyer_phone, origin:row.origin, sourceRef:row.source_ref,
        confirmationRef:row.confirmation_ref, paymentReference:row.payment_reference, paymentSource:row.payment_source,
        paymentActorId:row.payment_actor_id, reservationMinutes:row.reservation_minutes}),
    };
  }

  private readAccess(actor:SalesActor) {
    authorize(actor,[...staff,'CUSTOMER']);
    if (actor.role === 'CUSTOMER' || actor.integration) ensure(actor.clientId,'FORBIDDEN','Sesión sin comercio.',403);
  }

  async get(actor:SalesActor,id:string) {
    this.readAccess(actor);
    return this.view(await this.row(actor,z.uuid().parse(id)),actor.role === 'CUSTOMER' || actor.integration !== undefined);
  }

  async list(actor:SalesActor,input:unknown) {
    this.readAccess(actor);
    const {limit,offset} = z.object({limit:z.coerce.number().int().min(1).max(100).default(25),
      offset:z.coerce.number().int().min(0).max(1_000_000).default(0)}).strict().parse(input);
    const customer=actor.role==='CUSTOMER' || actor.integration !== undefined;
    const scope:SqlValue[]=customer ? [actor.orgId,actor.clientId!] : [actor.orgId];
    const where='s.org_id=?'+(customer ? ' AND s.client_id=?' : '');
    const rows=await this.store.all(`SELECT s.*,c.name AS client_name,o.status AS operational_state
      FROM sales s JOIN clients c ON c.org_id=s.org_id AND c.id=s.client_id
      LEFT JOIN inventory_orders o ON o.org_id=s.org_id AND o.id=s.order_id
      WHERE ${where} ORDER BY s.updated_at DESC,s.id LIMIT ? OFFSET ?`,...scope,limit+1,offset);
    return {items:rows.slice(0,limit).map(row=>this.view(row,customer)),hasMore:rows.length>limit,limit,offset};
  }

  private integration(actor:SalesActor,kind:'CHECKOUT'|'PAYMENT') {
    ensure(actor.integration?.kind===kind && actor.clientId,'FORBIDDEN','Integración no autorizada.',403);
    return actor.clientId;
  }

  private freight(orgId:string,clientId:string,code:string) {
    const policy=salesPolicy(orgId,clientId);
    ensure(policy,'INVALID_TRANSITION','El comercio no tiene política válida de entrega y reserva.',409);
    const zone=policy.zones.find(item=>item.code===code);
    ensure(zone,'INVALID_TRANSITION','Zona fuera de cobertura.',409);
    return {coverageZone:zone.code,freightPyg:zone.freightPyg,reservationMinutes:policy.reservationMinutes,currency:'PYG'};
  }

  coverage(actor:SalesActor,input:unknown) {
    const clientId=this.integration(actor,'CHECKOUT');
    const {zone}=z.object({zone:zoneCode}).strict().parse(input);
    return this.freight(actor.orgId,clientId,zone);
  }

  stock(actor:SalesActor,input:unknown) {
    const clientId=this.integration(actor,'CHECKOUT');
    const {sku}=z.object({sku:text(100)}).strict().parse(input);
    return this.inventory.sellableStock(actor,{sku,clientId});
  }

  async catalog(actor:SalesActor,input:unknown) {
    const clientId=this.integration(actor,'CHECKOUT');
    const filters=z.object({q:z.string().trim().max(200).optional(),limit:z.coerce.number().int().min(1).max(100).optional(),
      offset:z.coerce.number().int().min(0).max(1_000_000).optional()}).strict().parse(input);
    const page=await this.inventory.catalogPage(actor,{...filters,clientId,active:'1'});
    return {...page,items:page.items.map(({sku,name,pricePyg,variant,variantGroup,description,saleTerms})=>
      ({sku,name,pricePyg,variant,variantGroup,description,saleTerms}))};
  }

  async quote(actor:SalesActor,input:unknown) {
    const clientId=this.integration(actor,'CHECKOUT');
    const b=quoteInput.parse(input);
    return this.logistics.command(actor,'sales.quote',{...b,clientId},staff,async()=>{
      const {freightPyg,reservationMinutes}=this.freight(actor.orgId,clientId,b.coverageZone);
      ensure(!await this.store.one("SELECT id FROM sales WHERE org_id=? AND client_id=? AND origin='API' AND source_ref=?",actor.orgId,clientId,b.sourceRef),
        'VERSION_CONFLICT','La referencia de cotización ya existe. Reintentá con el mismo comando.',409);
      const lines:SaleLine[]=[];
      const ids=new Set<string>();
      for (const line of b.lines) {
        const product=await this.inventory.sellableStock(actor,{sku:line.sku,clientId});
        ensure(product.active && product.pricePyg!=null,'INVALID_TRANSITION',`El SKU ${line.sku} debe estar activo y tener precio.`,409);
        ensure(!ids.has(product.productId),'VALIDATION_ERROR','Cada SKU debe aparecer una sola vez.',400);
        ensure(product.sellable>=line.quantity,'INSUFFICIENT_STOCK',`Stock NEXORA insuficiente para ${line.sku}.`,409);
        ids.add(product.productId);
        const row=await this.store.one('SELECT name FROM inventory_products WHERE id=? AND org_id=? AND client_id=?',product.productId,actor.orgId,clientId);
        lines.push({productId:product.productId,sku:product.sku,name:row!.name,quantity:line.quantity,pricePyg:product.pricePyg});
      }
      const id=randomUUID(), now=this.clock().toISOString();
      const total=freightPyg+lines.reduce((sum,line)=>sum+line.pricePyg*line.quantity,0);
      ensure(total>0,'VALIDATION_ERROR','El total debe ser positivo para el circuito de prepago.',400);
      await this.store.run(`INSERT INTO sales(id,org_id,client_id,origin,source_ref,buyer_name,buyer_phone,destination,
        coverage_zone,delivery_date,window_start,window_end,lines_json,freight_pyg,total_pyg,reservation_minutes,
        state,payment_state,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'QUOTED','PENDING',?,?,?)`,
        id,actor.orgId,clientId,'API',b.sourceRef,b.buyerName,b.buyerPhone,b.destination,b.coverageZone,b.deliveryDate,
        b.windowStart??null,b.windowEnd??null,JSON.stringify(lines),freightPyg,total,reservationMinutes,actor.id,now,now);
      return this.get(actor,id);
    });
  }

  async confirm(actor:SalesActor,id:string,input:unknown) {
    const clientId=this.integration(actor,'CHECKOUT');
    const b=confirmInput.parse(input);
    return this.logistics.command(actor,`sales.${id}.confirm`,{...b,clientId},staff,async()=>{
      const row=await this.row(actor,z.uuid().parse(id));
      ensure(b.totalPyg===row.total_pyg,'VERSION_CONFLICT','El total aceptado cambió. Volvé a cotizar.',409);
      if (row.state==='AWAITING_PAYMENT' || row.state==='CONFIRMED') {
        ensure(row.state==='CONFIRMED' || row.expires_at>this.clock().toISOString(),'INVALID_TRANSITION','La reserva venció. Emití una nueva cotización.',409);
        ensure(row.confirmation_ref===b.confirmationRef,'VERSION_CONFLICT','La venta ya tiene otra confirmación.',409);
        return this.get(actor,id);
      }
      ensure(row.state==='QUOTED','INVALID_TRANSITION','Esta cotización ya está cerrada.',409);
      ensure(row.origin==='API','INVALID_TRANSITION','Emití una cotización por API.',409);
      const delivery=this.freight(actor.orgId,clientId,row.coverage_zone);
      ensure(delivery.freightPyg===row.freight_pyg && delivery.reservationMinutes===row.reservation_minutes,
        'VERSION_CONFLICT','Cambió la política de entrega. Volvé a cotizar.',409);
      ensure(!await this.store.one('SELECT id FROM sales WHERE org_id=? AND client_id=? AND confirmation_ref=? AND id<>?',
        actor.orgId,clientId,b.confirmationRef,id),'VERSION_CONFLICT','La compra ya se confirmó en otra cotización.',409);
      const lines=JSON.parse(row.lines_json) as SaleLine[];
      for (const line of lines) {
        const product=await this.inventory.sellableStock(actor,{sku:line.sku,clientId:row.client_id});
        ensure(product.productId===line.productId && product.active && product.pricePyg===line.pricePyg,'VERSION_CONFLICT',
          `Cambió el SKU ${line.sku}. Emití una nueva cotización y pedí aceptación.`,409);
      }
      const order=await this.inventory.createOrder(actor,{commandId:randomUUID(),clientId:row.client_id,externalId:'VENTA-'+id,
        orderDate:row.delivery_date,destination:row.destination,recipientName:row.buyer_name,recipientPhone:row.buyer_phone,
        windowStart:row.window_start,windowEnd:row.window_end,lines:lines.map(({productId,quantity})=>({productId,quantity}))});
      await this.inventory.reserveOrder(actor,order.id,{commandId:randomUUID()});
      const time=this.clock();
      const expires=new Date(time.getTime()+row.reservation_minutes*60_000).toISOString();
      await this.store.run("UPDATE sales SET order_id=?,state='AWAITING_PAYMENT',confirmation_ref=?,expires_at=?,updated_at=? WHERE id=? AND org_id=?",
        order.id,b.confirmationRef,expires,time.toISOString(),id,actor.orgId);
      return this.get(actor,id);
    });
  }

  async verifyPayment(actor:SalesActor,id:string,input:unknown) {
    const clientId=this.integration(actor,'PAYMENT');
    ensure(actor.integration?.kind==='PAYMENT','FORBIDDEN','Integración no autorizada.',403);
    const source=actor.integration.provider;
    const b=paymentInput.parse(input);
    return this.logistics.command(actor,`sales.${id}.payment.verify`,{...b,clientId,source},staff,async()=>{
      const row=await this.row(actor,z.uuid().parse(id));
      if (row.state==='CONFIRMED' && row.payment_reference===b.reference && row.payment_source===source && row.total_pyg===b.amountPyg)
        return this.get(actor,id);
      const now=this.clock().toISOString();
      ensure(row.state==='AWAITING_PAYMENT' && row.expires_at>now,'INVALID_TRANSITION','Reserva vencida o cerrada. Revisá el pago con el comercio.',409);
      ensure(row.total_pyg===b.amountPyg,'VALIDATION_ERROR','El importe acreditado debe coincidir con el total.',400);
      ensure(row.origin==='API' && row.operational_state==='RESERVED','INVALID_TRANSITION','El pedido no tiene una reserva operativa válida.',409);
      ensure(!await this.store.one('SELECT id FROM sales WHERE org_id=? AND payment_reference=? AND (payment_source=? OR client_id=?) AND id<>?',
        actor.orgId,b.reference,source,clientId,id),'VERSION_CONFLICT','La referencia de pago ya fue aplicada.',409);
      await this.store.run(`UPDATE sales SET state='CONFIRMED',payment_state='VERIFIED',payment_reference=?,payment_source=?,
        payment_actor_id=?,paid_at=?,updated_at=? WHERE org_id=? AND id=?`,b.reference,source,actor.id,now,now,actor.orgId,id);
      return this.get(actor,id);
    });
  }

  private async close(actor:Actor,row:Row,state:'CANCELLED'|'EXPIRED',reason:string) {
    if (row.order_id) {
      await this.inventory.unreserveOrder(actor,row.order_id,{commandId:randomUUID()},true);
      await this.inventory.cancelOrder(actor,row.order_id,{commandId:randomUUID(),reason},true);
    }
    await this.store.run(`UPDATE sales SET state=?,payment_state=CASE WHEN payment_state='VERIFIED' THEN 'REFUND_PENDING' ELSE payment_state END,
      updated_at=? WHERE org_id=? AND id=?`,state,this.clock().toISOString(),actor.orgId,row.id);
  }

  async cancel(actor:SalesActor,id:string,input:unknown) {
    if(actor.integration) this.integration(actor,'CHECKOUT');
    const b=cancelInput.parse(input);
    return this.logistics.command(actor,`sales.${id}.cancel`,{...b,clientId:actor.integration?actor.clientId:null},staff,async()=>{
      const row=await this.row(actor,z.uuid().parse(id));
      if (row.state==='CANCELLED') return this.get(actor,id);
      ensure(['QUOTED','AWAITING_PAYMENT','CONFIRMED'].includes(row.state),'INVALID_TRANSITION','La venta ya está cerrada.',409);
      await this.close(actor,row,'CANCELLED',b.reason);
      return this.get(actor,id);
    });
  }

  async expireDue() {
    const time=this.clock().toISOString();
    const due=await this.store.all("SELECT id,org_id,created_by FROM sales WHERE state='AWAITING_PAYMENT' AND expires_at<=? ORDER BY expires_at,id LIMIT 50",time);
    for (const item of due) {
      const actor:Actor={id:item.created_by,orgId:item.org_id,role:'OPERATIONS',name:'Vencimiento automático',driverId:null};
      await this.store.transaction(async()=>{
        const row=await this.row(actor,item.id);
        if (row.state!=='AWAITING_PAYMENT' || row.expires_at>time) return;
        await this.logistics.command(actor,`sales.${item.id}.expire`,{commandId:randomUUID()},staff,async()=>{
          await this.close(actor,row,'EXPIRED','Vencimiento automático de reserva comercial');
          return {id:item.id,state:'EXPIRED'};
        });
      });
    }
  }
}

export function startSaleExpiry(store:Database,onError:(error:unknown)=>void) {
  const sales=new Sales(store);
  let active:Promise<void> | undefined;
  const sweep=()=>{
    active ??= sales.expireDue().catch(onError).finally(()=>{ active=undefined; });
  };
  sweep();
  const interval=setInterval(sweep,30_000);
  interval.unref();
  return async ()=>{
    clearInterval(interval);
    await active;
  };
}
