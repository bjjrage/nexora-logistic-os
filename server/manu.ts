import { z } from 'zod';
import type { Actor } from './auth.ts';
import type { Database } from './database.ts';
import { ensure } from './errors.ts';
import type { SalesActor } from './sales-config.ts';
import type { Sales } from './sales.ts';
import { requireCommercialPortal } from './client-service-mode.ts';
import { commercialReply } from './commercial-bot.ts';
import { resolveCommercialCoverage } from './commercial-coverage.ts';

const profile = z.object({
  name:z.string().trim().min(1).max(80), business:z.string().trim().max(1200),
  tone:z.string().trim().max(120), instructions:z.string().trim().max(1000),
  active:z.boolean(), monthlyCents:z.number().int().min(0).max(100000), revision:z.number().int().nonnegative(),
}).strict();
const event = z.discriminatedUnion('type', [
  z.object({type:z.literal('message'), id:z.uuid(), message:z.string().trim().min(1).max(1000)}).strict(),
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
    const catalog=await this.store.one('SELECT COUNT(*) AS products FROM inventory_products WHERE '+tenant+' AND active=1',...scope(a));
    const version=await this.store.one('SELECT MAX(version) AS version FROM catalog_changes WHERE '+tenant,...scope(a));
    const month=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Asuncion',year:'numeric',month:'2-digit'}).format(new Date());
    const usage=await this.store.one('SELECT SUM(input_tokens) AS inputs,SUM(output_tokens) AS outputs,SUM(charged_nanos) AS charged,SUM(CASE WHEN charged_nanos IS NULL THEN reserved_nanos ELSE 0 END) AS pending FROM manu_usage WHERE '+tenant+' AND month=?',...scope(a),month);
    return {settings,catalog:{...catalog,...version},month,usage,providerConfigured:Boolean(process.env.NEXORA_NX04_OPENAI_API_KEY?.trim())};
  }
  async configure(a:Actor,input:unknown) {
    const p=profile.parse(input);
    const old=await this.settings(a,true);
    ensure(old.revision===p.revision,'VERSION_CONFLICT','Actualizá la configuración antes de guardar.',409);
    await this.store.run('UPDATE manu_settings SET name=?,business=?,tone=?,instructions=?,active=?,monthly_cents=?,revision=revision+1 WHERE '+tenant,p.name,p.business,p.tone,p.instructions,Number(p.active),p.monthlyCents,...scope(a));
    return {saved:true};
  }
  async threads(a:Actor) {
    return this.store.all('SELECT id,human,updated_at FROM manu_threads WHERE '+tenant+' ORDER BY updated_at DESC LIMIT 100',...scope(a));
  }
  async messages(a:Actor,id:string) {
    const row=await this.store.one('SELECT human,revision FROM manu_threads WHERE '+thread,...scope(a),z.uuid().parse(id));
    ensure(row,'NOT_FOUND','Conversación no encontrada.',404);
    const rows=await this.store.all('SELECT role,content,created_at FROM manu_messages WHERE '+tenant+' AND thread_id=? ORDER BY revision DESC LIMIT 100',...scope(a),id);
    return {human:Number(row.human),revision:Number(row.revision),messages:rows.reverse()};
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
  async receive(a:SalesActor,id:string,input:unknown) {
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
      const history=(await this.messages(a,id)).messages.filter(m=>!m.content.startsWith('{')).slice(-12).map(m=>({role:m.role==='user'?'user':'assistant',content:String(m.content)}));
      await this.append(a,id,e.id,'user',content);
      if(!config.active || state.human) {
        ensure(e.type==='message','INVALID_TRANSITION','La compra automática está pausada.',409);
        return {};
      }
      if(e.type==='message') return {history,revision:state.revision+1,config};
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
      const {name,business,tone,instructions}=received.config;
      const result=await commercialReply(this.store,this.sales,a,{message:e.message},JSON.stringify({name,business,tone,instructions}),received.history);
      await this.store.transaction(async()=>{
        const current=await this.settings(a,true);
        const state=await this.store.one('SELECT human,revision FROM manu_threads WHERE '+thread,...scope(a),id);
        const access=await this.store.one("SELECT commercial_portal FROM clients WHERE org_id=? AND id=? AND service_mode='COMMERCIAL' AND archived_at IS NULL",...scope(a));
        if(access?.commercial_portal===1 && current.active && current.revision===received.config!.revision && !state?.human && state?.revision===received.revision)
          await this.append(a,id,e.id,'assistant',result.message);
      });
    }
    return this.messages(a,id);
  }
}
