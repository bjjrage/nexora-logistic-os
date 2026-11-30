import { randomBytes,randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hash,type Actor } from './auth.ts';
import { ensure } from './errors.ts';
import type { Manu } from './manu.ts';
import { requireCommercialPortal } from './client-service-mode.ts';
import { merchantCheckout } from './sales-config.ts';

const token=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export class ProductLinks {
  manu:Manu;
  constructor(manu:Manu){this.manu=manu;}
  async issue(actor:Actor,body:unknown) {
    const selection=z.union([z.object({productId:z.uuid()}).strict(),z.object({sku:z.string().trim().min(1).max(100)}).strict()]).parse(body);
    ensure(actor.clientId,'FORBIDDEN','Se requiere un comercio.',403);
    const checkout=await merchantCheckout(this.manu.store,actor.orgId,actor.clientId);
    const selected='productId' in selection?await this.manu.store.one('SELECT sku FROM inventory_products WHERE org_id=? AND client_id=? AND id=?',actor.orgId,actor.clientId,selection.productId):selection;
    ensure(selected,'NOT_FOUND','Producto no encontrado.',404);
    const stock=await this.manu.sales.stock(checkout,{sku:selected.sku});
    ensure(stock.active,'INVALID_TRANSITION','Producto inactivo.',409);
    await this.manu.settings(actor);
    return this.create(checkout.orgId,actor.clientId,checkout.id,stock.sku,null);
  }
  private async create(org:string,client:string,principal:string,sku:string,thread:string|null){
    const key=randomBytes(32).toString('base64url');
    const expires=new Date(Date.now()+(thread?1:30)*86400000).toISOString();
    await this.manu.store.run('INSERT INTO manu_links(digest,org_id,client_id,integration_id,sku,thread_id,expires_at) VALUES(?,?,?,?,?,?,?)',
      hash(key),org,client,principal,sku,thread,expires);
    return {key,expires};
  }
  private async lookup(key:string,session:boolean) {
    const row=await this.manu.store.one('SELECT * FROM manu_links WHERE digest=? AND expires_at>?',hash(token.parse(key)),new Date().toISOString());
    ensure(row && Boolean(row.thread_id)===session,'NOT_FOUND','Enlace vencido o inválido.',404);
    const actor=await merchantCheckout(this.manu.store,row.org_id,row.client_id,row.integration_id);
    await requireCommercialPortal(this.manu.store,actor);
    return {row,actor};
  }
  async open(key:string){
    const {row,actor}=await this.lookup(key,false);
    return this.create(actor.orgId,row.client_id,actor.id,row.sku,randomUUID());
  }
  async read(key:string){
    const {row,actor}=await this.lookup(key,true);
    const stock=await this.manu.sales.stock(actor,{sku:row.sku});
    const config=await this.manu.settings(actor);
    const exists=await this.manu.store.one('SELECT quote_id FROM manu_threads WHERE org_id=? AND client_id=? AND id=?',actor.orgId,row.client_id,row.thread_id);
    const product=await this.manu.store.one('SELECT name,variant FROM inventory_products WHERE org_id=? AND client_id=? AND id=?',actor.orgId,row.client_id,stock.productId);
    const sale=exists?.quote_id?await this.manu.sales.get(actor,exists.quote_id):null;
    return {sku:row.sku,product,stock:{pricePyg:stock.pricePyg,sellable:stock.sellable,active:stock.active},sale,assistant:config.name,active:Boolean(config.active),conversation:exists?await this.manu.messages(actor,row.thread_id):null};
  }
  async send(key:string,body:unknown){
    const {row,actor}=await this.lookup(key,true);
    const data=z.looseObject({type:z.enum(['message','quote','confirm'])}).parse(body);
    return this.manu.receive(actor,row.thread_id,data.type==='quote'?{...data,sku:row.sku}:data,row.sku);
  }
}
