import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from './auth.ts';
import { authorize } from './auth.ts';
import type { Database } from './database.ts';
import { ensure } from './errors.ts';
import { Inventory } from './inventory.ts';

const item = z.object({productId:z.uuid(),quantity:z.number().int().min(1).max(100000)}).strict();
const prepare = z.object({id:z.uuid(),locationId:z.uuid(),items:z.array(item).min(1).max(100)}).strict();
const receipt = z.object({id:z.uuid(),revision:z.uuid(),commandId:z.uuid(),items:z.array(item.extend({
  quantity:z.number().int().min(0).max(100000),serials:z.array(z.string().trim().min(1).max(160)).max(5000).optional()
})).min(1).max(100)}).strict();
type Line = {productId:string;name:string;sku:string;tracking:string;quantity:number;received:number};

// Unassigned receiving depots and those already serving this commerce are selectable.
const destinationsSql = `SELECT l.id,l.name FROM inventory_locations l WHERE l.org_id=? AND l.active=1 AND l.kind='DEPOT'
 AND (NOT EXISTS (SELECT 1 FROM inventory_movements m WHERE m.org_id=l.org_id AND m.to_location_id=l.id)
 OR EXISTS (SELECT 1 FROM inventory_movements m WHERE m.org_id=l.org_id AND m.to_location_id=l.id AND m.client_id=?))`;

export class Transfers {
  db:Database;
  constructor(db:Database){this.db=db;}
  private customer(a:Actor){
    ensure(a.role==='CUSTOMER' && a.clientId,'FORBIDDEN','Ingresá con la cuenta del comercio.',403);
    return a.clientId;
  }
  async board(a:Actor,staff:boolean){
    if(staff)authorize(a,['ADMIN','OPERATIONS','DEPOT']);
    const filter=staff?'':' AND t.client_id=?';
    const args=staff?[a.orgId]:[a.orgId,this.customer(a)];
    const rows=await this.db.all(`SELECT t.*,l.name AS destination,c.name AS commerce FROM merchant_transfers t
      JOIN inventory_locations l ON l.id=t.location_id JOIN clients c ON c.id=t.client_id
      WHERE t.org_id=?`+filter+' ORDER BY t.created_at DESC,t.id',...args);
    const destinations=staff?[]:await this.db.all(destinationsSql+' ORDER BY l.name',a.orgId,this.customer(a));
    return {destinations,transfers:rows.map(r=>({id:r.id,state:r.state,revision:r.revision,destination:r.destination,commerce:r.commerce,created:r.created_at,items:JSON.parse(r.manifest) as Line[]}))};
  }
  async prepare(a:Actor,input:unknown){
    const client=this.customer(a), b=prepare.parse(input);
    return this.db.transaction(async()=>{
      const prior=await this.db.one('SELECT * FROM merchant_transfers WHERE id=?',b.id);
      if(prior){
        const lines:Line[]=JSON.parse(prior.manifest);
        ensure(prior.client_id===client && prior.org_id===a.orgId && prior.creator===a.id && prior.location_id===b.locationId &&
          JSON.stringify(b.items)===JSON.stringify(lines.map(({productId,quantity})=>({productId,quantity}))), 'VERSION_CONFLICT','El remito ya existe.');
        return {id:b.id};
      }
      ensure(await this.db.one(destinationsSql+' AND l.id=?',a.orgId,client,b.locationId),'VALIDATION_ERROR','Elegí un depósito NEXORA habilitado.');
      ensure(await this.db.one('SELECT id FROM clients WHERE id=? AND org_id=? AND archived_at IS NULL',client,a.orgId),'FORBIDDEN','Comercio archivado.',403);
      ensure(new Set(b.items.map(i=>i.productId)).size===b.items.length,'VALIDATION_ERROR','Hay productos repetidos.');
      const lines:Line[]=[];
      for(const i of b.items){
        const p=await this.db.one('SELECT id,name,tracking,sku FROM inventory_products WHERE org_id=? AND client_id=? AND id=? AND active=1',a.orgId,client,i.productId);
        ensure(p,'NOT_FOUND','Producto no disponible.',404);
        const reserved=await this.db.run('UPDATE merchant_stock SET quantity=quantity-?,revision=? WHERE org_id=? AND client_id=? AND product_id=? AND quantity>=?',i.quantity,b.id,a.orgId,client,i.productId,i.quantity);
        ensure(Number(reserved.changes)===1,'INVALID_TRANSITION','Stock propio insuficiente para '+p.sku+'.');
        lines.push({...i,sku:p.sku,name:p.name,tracking:p.tracking,received:0});
      }
      await this.db.run("INSERT INTO merchant_transfers(id,org_id,client_id,location_id,creator,manifest,state,created_at,revision) VALUES(?,?,?,?,?,?,'PREPARED',?,?)",b.id,a.orgId,client,b.locationId,a.id,JSON.stringify(lines),new Date().toISOString(),b.id);
      return {id:b.id};
    });
  }
  async dispatch(a:Actor,id:string,cancel:boolean){
    const client=this.customer(a);
    return this.db.transaction(async()=>{
      const t=await this.db.one('SELECT * FROM merchant_transfers WHERE org_id=? AND client_id=? AND id=?',a.orgId,client,id);
      ensure(t,'NOT_FOUND','Remito no encontrado.',404);
      const state=cancel?'CANCELLED':'TRANSIT';
      if(t.state===state || (!cancel && t.dispatched_at))return {id};
      ensure(t.state==='PREPARED','INVALID_TRANSITION','El remito ya salió de preparación.');
      const version=randomUUID();
      if(cancel)for(const i of JSON.parse(t.manifest) as Line[]){
        await this.db.run(`INSERT INTO merchant_stock(org_id,client_id,product_id,quantity,revision) VALUES(?,?,?,?,?)
          ON CONFLICT(product_id) DO UPDATE SET quantity=merchant_stock.quantity+excluded.quantity,revision=excluded.revision`,a.orgId,client,i.productId,i.quantity,version);
      }
      await this.db.run('UPDATE merchant_transfers SET state=?,revision=?,dispatched_at=? WHERE id=?',state,version,cancel?null:new Date().toISOString(),id);
      return {id};
    });
  }
  async receive(a:Actor,input:unknown){
    authorize(a,['ADMIN','OPERATIONS','DEPOT']);
    const b=receipt.parse(input);
    return this.db.transaction(async()=>{
      const t=await this.db.one('SELECT * FROM merchant_transfers WHERE org_id=? AND id=?',a.orgId,b.id);
      ensure(t,'NOT_FOUND','Remito no encontrado.',404);
      if(t.revision===b.commandId && t.receiver===a.id)return {id:b.id};
      ensure(t.revision===b.revision && ['TRANSIT','DIFFERENCE'].includes(t.state),'VERSION_CONFLICT','Actualizá el remito antes de recibir.');
      const lines:Line[]=JSON.parse(t.manifest);
      ensure(b.items.length===lines.length && new Set(b.items.map(i=>i.productId)).size===lines.length,'VALIDATION_ERROR','Revisá las líneas recibidas.');
      for(const i of b.items){
        const line=lines.find(l=>l.productId===i.productId);
        ensure(line,'VALIDATION_ERROR','Producto ajeno al remito.');
        if(i.quantity)await new Inventory(this.db).receive(a,{commandId:randomUUID(),clientId:t.client_id,locationId:t.location_id,productId:i.productId,
          quantity:i.quantity,serials:i.serials?.map(serial=>({serial})),reference:b.id,reason:'Traslado desde depósito propio'});
        line.received+=i.quantity;
      }
      const state=lines.every(i=>i.quantity===i.received)?'RECEIVED':'DIFFERENCE';
      await this.db.run('UPDATE merchant_transfers SET state=?,manifest=?,revision=?,receiver=?,received_at=? WHERE id=?',state,JSON.stringify(lines),b.commandId,a.id,new Date().toISOString(),b.id);
      return {id:b.id};
    });
  }
}

