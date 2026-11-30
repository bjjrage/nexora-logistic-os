import { z } from 'zod';
import type { Actor } from './auth.ts';
import type { Database } from './database.ts';
import { DomainError, ensure } from './errors.ts';
import { merchantCheckout, type SalesActor } from './sales-config.ts';
import { Inventory } from './inventory.ts';
import type { Sales } from './sales.ts';
import { requireCommercialPortal } from './client-service-mode.ts';
import { commercialReply } from './commercial-bot.ts';
import { commercialCoverageConfiguration, resolveCommercialCoverage } from './commercial-coverage.ts';

const profile = z.object({
  name:z.string().trim().min(1).max(80), business:z.string().trim().max(1200),
  tone:z.string().trim().max(120), instructions:z.string().trim().max(1000),
  active:z.boolean(), monthlyCents:z.number().int().min(0).max(100000), revision:z.number().int().nonnegative(),
}).strict();
const draftFields = z.object({
  quantity:z.number().int().min(1).max(200).optional(),
  address:z.string().trim().max(500).optional(),
  buyerName:z.string().trim().max(500).optional(),
  buyerPhone:z.string().trim().max(80).optional(),
  deliveryDate:z.union([z.iso.date(),z.literal('')]).optional(),
}).strict();
const event = z.discriminatedUnion('type', [
  z.object({type:z.literal('message'), id:z.uuid(), message:z.string().trim().min(1).max(1000), draft:draftFields.optional()}).strict(),
  z.object({type:z.literal('quote'), id:z.uuid(), sku:z.string().trim().min(1).max(100), quantity:z.number().int().min(1).max(200),
    address:z.string().trim().min(5).max(500), buyerName:z.string().trim().min(1).max(500),
    buyerPhone:z.string().trim().min(1).max(80), deliveryDate:z.iso.date()}).strict(),
  z.object({type:z.literal('confirm'), id:z.uuid(), quoteId:z.uuid(), accepted:z.literal(true), totalPyg:z.number().int().positive()}).strict(),
]);
const humanAction = z.discriminatedUnion('type', [
  z.object({type:z.literal('control'),human:z.boolean()}).strict(),
  z.object({type:z.literal('reply'),id:z.uuid(),message:z.string().trim().min(1).max(2000)}).strict(),
]);
const scope = (actor:Actor) => {
  ensure(actor.clientId,'FORBIDDEN','Se requiere un comercio.',403);
  return [actor.orgId,actor.clientId];
};
const tenant = 'org_id=? AND client_id=?';
const thread = tenant + ' AND id=?';
const time = () => new Date().toISOString();

export class Manu {
  store:Database;
  sales:Sales;
  constructor(store:Database,sales:Sales) { this.store=store; this.sales=sales; }

  async settings(a:Actor, lock=false) {
    await this.store.run('INSERT INTO manu_settings(org_id,client_id) VALUES(?,?) ON CONFLICT(org_id,client_id) DO NOTHING',...scope(a));
    return (await this.store.one('SELECT * FROM manu_settings WHERE '+tenant+(lock && this.store.kind==='postgres'?' FOR UPDATE':''),...scope(a)))!;
  }
  async dashboard(a:Actor) {
    const settings=await this.settings(a);
    const catalog=await new Inventory(this.store).sellableCatalogSummary(a, scope(a)[1]);
    const checkout=await merchantCheckout(this.store,a.orgId,scope(a)[1]).catch(error=>{
      if(error instanceof DomainError && error.status<500) return null;
      throw error;
    });
    const version=await this.store.one('SELECT MAX(version) AS version FROM catalog_changes WHERE '+tenant,...scope(a));
    const month=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Asuncion',year:'numeric',month:'2-digit'}).format(new Date());
    const usage=await this.store.one('SELECT SUM(input_tokens) AS inputs,SUM(output_tokens) AS outputs,SUM(charged_nanos) AS charged,SUM(CASE WHEN charged_nanos IS NULL THEN reserved_nanos ELSE 0 END) AS pending FROM manu_usage WHERE '+tenant+' AND month=?',...scope(a),month);
    const coverage=checkout?await commercialCoverageConfiguration(checkout):null;
    return {settings,catalog:{...catalog,...version},month,usage,checkout:Boolean(checkout),coverageConfigured:Boolean(coverage),syntheticCoverage:coverage==='QA_SYNTHETIC',providerConfigured:Boolean(process.env.NEXORA_NX04_OPENAI_API_KEY?.trim())};
  }
  async configure(a:Actor,input:unknown) {
    const p=profile.parse(input);
    const old=await this.settings(a,true);
    ensure(old.revision===p.revision,'VERSION_CONFLICT','Actualizá la configuración antes de guardar.',409);
    await this.store.run('UPDATE manu_settings SET name=?,business=?,tone=?,instructions=?,active=?,monthly_cents=?,revision=revision+1 WHERE '+tenant,p.name,p.business,p.tone,p.instructions,Number(p.active),p.monthlyCents,...scope(a));
    return {saved:true};
  }
  async threads(a:Actor) {
    const rows=await this.store.all([
      'SELECT t.id,t.human,t.updated_at,t.product_sku,t.quote_id,t.checkout_draft,p.name AS product_name',
      'FROM manu_threads t LEFT JOIN inventory_products p ON p.org_id=t.org_id AND p.client_id=t.client_id AND p.sku=t.product_sku',
      'WHERE t.org_id=? AND t.client_id=? ORDER BY t.updated_at DESC,t.id LIMIT 100',
    ].join(' '),...scope(a));
    return rows.map(({checkout_draft,product_name,...item})=>({
      ...item,productName:product_name??null,buyerName:checkout_draft?draftFields.parse(JSON.parse(checkout_draft)).buyerName??null:null,
    }));
  }
  async messages(a:Actor,id:string) {
    const row=await this.store.one('SELECT human,revision,checkout_draft,product_sku,quote_id FROM manu_threads WHERE '+thread,...scope(a),z.uuid().parse(id));
    ensure(row,'NOT_FOUND','Conversación no encontrada.',404);
    const rows=await this.store.all('SELECT role,content,created_at FROM manu_messages WHERE '+tenant+' AND thread_id=? ORDER BY revision DESC LIMIT 100',...scope(a),id);
    const draft=draftFields.parse(row.checkout_draft?JSON.parse(row.checkout_draft):{});
    const sale=row.quote_id?await this.sales.get(a,row.quote_id):null;
    return {human:Number(row.human),revision:Number(row.revision),messages:rows.reverse(),draft,sku:row.product_sku??null,
      sale:sale?{id:sale.id,orderId:sale.orderId,totalPyg:sale.totalPyg,state:sale.state}:null};
  }
  private async append(a:Actor,id:string,eventId:string,role:string,content:string) {
    const row=await this.store.one('UPDATE manu_threads SET revision=revision+1,updated_at=? WHERE '+thread+' RETURNING revision',time(),...scope(a),id);
    await this.store.run('INSERT INTO manu_messages(org_id,client_id,thread_id,id,role,content,created_at,revision) VALUES(?,?,?,?,?,?,?,?)',...scope(a),id,eventId,role,content,time(),row!.revision);
  }
  async control(a:Actor,id:string,input:unknown) {
    const action=humanAction.parse(input);
    await this.settings(a,true);
    const state=await this.messages(a,id);
    if(action.type==='control') {
      await this.store.run('UPDATE manu_threads SET human=?,revision=revision+1,updated_at=? WHERE '+thread,Number(action.human),time(),...scope(a),id);
    } else {
      ensure(state.human,'INVALID_TRANSITION','Tomá la conversación para responder.',409);
      const prior=await this.store.one("SELECT content FROM manu_messages WHERE "+tenant+" AND thread_id=? AND id=? AND role='human'",...scope(a),id,action.id);
      if(prior) ensure(prior.content===action.message,'VERSION_CONFLICT','Referencia de mensaje en uso.',409);
      else await this.append(a,id,action.id,'human',action.message);
    }
    return {saved:true};
  }
  async receive(a:SalesActor,id:string,input:unknown, productSku?:string) {
    z.uuid().parse(id);
    const e=event.parse(input);
    const received=await this.store.transaction(async()=>{
      await requireCommercialPortal(this.store,a);
      const config=await this.settings(a,true);
      await this.store.run('INSERT INTO manu_threads(org_id,client_id,id,updated_at) VALUES(?,?,?,?) ON CONFLICT(org_id,client_id,id) DO NOTHING',...scope(a),id,time());
      const state=(await this.store.one('SELECT * FROM manu_threads WHERE '+thread,...scope(a),id))!;
      const content=e.type==='message'?e.message:JSON.stringify(e);
      const prior=await this.store.one("SELECT content FROM manu_messages WHERE "+tenant+" AND thread_id=? AND id=? AND role='user'",...scope(a),id,e.id);
      if(prior) {
        ensure(prior.content===content,'VERSION_CONFLICT','Referencia de mensaje en uso.',409);
        return {};
      }
      const sku=productSku ?? state.product_sku ?? (e.type==='quote'?e.sku:null);
      const draft=e.type==='quote'?draftFields.parse({quantity:e.quantity,address:e.address,buyerName:e.buyerName,buyerPhone:e.buyerPhone,deliveryDate:e.deliveryDate}):
        e.type==='message'?e.draft:undefined;
      if(sku || draft) await this.store.run('UPDATE manu_threads SET product_sku=?,checkout_draft=COALESCE(?,checkout_draft) WHERE '+thread,
        sku,draft?JSON.stringify(draft):null,...scope(a),id);
      if(e.type==='message') {
        const history=(await this.messages(a,id)).messages.filter(m=>!m.content.startsWith('{')).slice(-12)
          .map(m=>({role:m.role==='user'?'user':'assistant',content:String(m.content)}));
        await this.append(a,id,e.id,'user',content);
        if(state.human) return {};
        const saved=draft??draftFields.parse(state.checkout_draft?JSON.parse(state.checkout_draft):{});
        const sale=state.quote_id?await this.sales.get(a,state.quote_id):null;
        return {history,revision:state.revision+1,config,context:{sku,quantity:saved.quantity,
          addressProvided:Boolean(saved.address),buyerDetailsProvided:Boolean(saved.buyerName&&saved.buyerPhone),
          deliveryDate:saved.deliveryDate, sale:sale?{state:sale.state,freightPyg:sale.freightPyg,totalPyg:sale.totalPyg,orderId:sale.orderId}:null}};
      }
      await this.append(a,id,e.id,'user',content);
      let response:string;
      if(e.type==='quote') {
        if(state.quote_id) {
          const previous=await this.sales.get(a,state.quote_id);
          ensure(!previous.orderId,'INVALID_TRANSITION','Esta conversación ya tiene un pedido.',409);
        }
        const zone=await resolveCommercialCoverage(this.sales,a,{address:e.address});
        const sale=await this.sales.quote(a,{commandId:e.id,sourceRef:'manu:'+id+':'+e.id,buyerName:e.buyerName,buyerPhone:e.buyerPhone,
          destination:e.address,deliveryDate:e.deliveryDate,coverageZone:zone.coverageZone,lines:[{sku:e.sku,quantity:e.quantity}]});
        await this.store.run('UPDATE manu_threads SET quote_id=? WHERE '+thread,sale.id,...scope(a),id);
        response=JSON.stringify({type:'quote',sale});
      } else {
        ensure(state.quote_id===e.quoteId,'INVALID_TRANSITION','La cotización no corresponde a esta conversación.',409);
        const sale=await this.sales.confirm(a,e.quoteId,{commandId:e.id,accepted:e.accepted,totalPyg:e.totalPyg,confirmationRef:'manu:'+id+':'+e.quoteId});
        response=JSON.stringify({type:'order',sale});
      }
      await this.append(a,id,e.id,'assistant',response);
      return {};
    });
    if(received.history && received.config && e.type==='message') {
      const {name,business,tone}=received.config;
      let reply='Tu consulta quedó en la bandeja del comercio. Podés continuar la compra desde el formulario.';
      if(received.config.active) {
        try {
          const result=await commercialReply(this.store,this.sales,a,{message:e.message},JSON.stringify({name,business,tone}),
            received.history,received.context);
          reply=result.message;
        } catch(error) {
          if(!(error instanceof DomainError) || !error.code.startsWith('BOT_')) throw error;
        }
      }
      await this.store.transaction(async()=>{
        const current=await this.settings(a,true);
        const state=await this.store.one('SELECT human,revision FROM manu_threads WHERE '+thread,...scope(a),id);
        const access=await this.store.one("SELECT commercial_portal FROM clients WHERE org_id=? AND id=? AND service_mode='COMMERCIAL' AND archived_at IS NULL",...scope(a));
        if(access?.commercial_portal===1 && current.revision===received.config!.revision && !state?.human && state?.revision===received.revision)
          await this.append(a,id,e.id,'assistant',reply);
      });
    }
    return this.messages(a,id);
  }
}
