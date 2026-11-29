import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {authorize,type Actor} from './auth.ts';
import type {Database,Row} from './database.ts';
import {ensure} from './errors.ts';
import {Logistics} from './domain.ts';
import {Routing} from './routing.ts';
import type {RoutingProviders} from './routing-providers.ts';
import {dispatchBoard,orderLines} from './dispatch-board.ts';
import {prepareAppend,applyAppend} from './dispatch-append.ts';
import {deliveryBlock} from './delivery-block.ts';
import {confirmDispatchLocations} from './dispatch-location-review.ts';
import {dispatchBatches,batchOrderIds,batchScopeSignature,batchConflict,holdsBatchOrders,optimizerVersion,proposalWindow} from './dispatch-batches.ts';
const roles:Actor['role'][]=['ADMIN','OPERATIONS'];
const inputSchema=z.object({commandId:z.uuid(),replacesProposalId:z.uuid().optional(),orderIds:z.array(z.uuid()).min(1).max(1000).optional(),reviewedInstructions:z.array(z.object({orderId:z.uuid(),text:z.string().max(4000)})).max(1000).default([]),date:z.iso.date().optional(),startAt:z.iso.datetime({offset:true}).optional(),endAt:z.iso.datetime({offset:true}).optional()}).strict();
const fingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function morning(date:string,timezone:string){
 const target=Date.parse(date+'T08:00:00Z');let instant=target;
 for(let i=0;i<3;i++){const parts=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(instant);const p=(name:string)=>parts.find(x=>x.type===name)!.value;const wall=Date.parse(`${p('year')}-${p('month')}-${p('day')}T${p('hour')}:${p('minute')}:${p('second')}Z`);instant+=target-wall;}
 return new Date(instant).toISOString();
}
export class ReservedDispatch{
 private routing:Routing;
 private db:Database;
 constructor(db:Database,providers?:RoutingProviders){this.db=db;this.routing=new Routing(db,providers);}
 async queue(actor:Actor,date?:string){
  authorize(actor,roles);
  const org=await this.db.one('SELECT timezone FROM organizations WHERE id=?',actor.orgId);
  ensure(org,'NOT_FOUND','No encontramos la empresa de esta cuenta.',404);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:org!.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  date=z.iso.date().parse(date??today);
  const orders=await this.db.all(`SELECT o.id,o.client_id,o.external_id,o.recipient_name,o.destination,o.order_date,o.updated_at,o.restrictions,c.name AS client_name,p.delivery_provider FROM inventory_orders o JOIN clients c ON c.id=o.client_id AND c.org_id=o.org_id LEFT JOIN client_delivery_policies p ON p.client_id=o.client_id AND p.org_id=o.org_id WHERE o.org_id=? AND o.status='RESERVED' AND NOT EXISTS(SELECT 1 FROM sales_fulfillment_holds h WHERE h.org_id=o.org_id AND h.order_id=o.id) AND o.order_date<=? AND NOT EXISTS(SELECT 1 FROM route_assignments a JOIN parcels q ON q.id=a.parcel_id AND q.org_id=a.org_id WHERE a.org_id=o.org_id AND q.shipment_id=o.shipment_id AND a.active=1) ORDER BY o.created_at,o.rowid LIMIT 1001`,actor.orgId,date);
  ensure(orders.length<=1000,'PLAN_LIMIT','Hay más de 1000 reservas pendientes. Organizá por jornadas para reducir el lote.');
  const ids=orders.map(o=>o.id),lines=await orderLines(this.db,actor,ids);
  const locations=ids.length?await this.db.all(`SELECT DISTINCT order_id,location_id FROM inventory_order_parcels WHERE org_id=? AND state='RESERVED' AND order_id IN(${ids.map(()=>'?').join(',')}) ORDER BY order_id,location_id`,actor.orgId,...ids):[];
  for(const order of orders){const places=locations.filter(l=>l.order_id===order.id);order.locationId=places.length===1?places[0].location_id:null;order.lines=lines.filter(l=>l.order_id===order.id);}
  return {date,today,timezone:org!.timezone,orders};
 }
 async board(actor:Actor,date?:string){return dispatchBoard(this.db,actor,await this.queue(actor,date));}
 private async free(actor:Actor,field:'vehicle_id'|'driver_id',id:string,start:string,end:string,held:Row[]=[]){
  if(held.some(b=>b.status==='PENDING'&&b.proposedRoutes.some((r:Row)=>{const slot=proposalWindow(b,r);return r[field==='vehicle_id'?'vehicleId':'driverId']===id&&slot.start<Date.parse(end)&&slot.end>Date.parse(start);})))return false;
  const route=await this.db.one(`SELECT r.id FROM routes r WHERE r.org_id=? AND r.${field}=? AND r.state<>'OPERATIONALLY_CLOSED' AND (r.state='IN_PROGRESS' OR(r.start_at<? AND r.end_at>?)) AND (r.state<>'DRAFT' OR EXISTS(SELECT 1 FROM route_assignments a WHERE a.org_id=r.org_id AND a.route_id=r.id AND a.active=1)) LIMIT 1`,actor.orgId,id,end,start);
  if(route)return false;
  return field!=='vehicle_id'||!await this.db.one("SELECT id FROM parcels WHERE org_id=? AND custody_type='VEHICLE' AND custody_id=? LIMIT 1",actor.orgId,id);
 }
 async organize(actor:Actor,input:unknown,automaticSchedule?:{startAt:string;endAt:string}):Promise<Row>{
  authorize(actor,roles);const body=inputSchema.parse(input),domain=new Logistics(this.db);
  // Resolve idempotency before geocoding/solving. Reused keys still validate actor and payload.
  if(await this.db.one('SELECT command_id FROM idempotency WHERE org_id=? AND command_id=?',actor.orgId,body.commandId))return domain.command(actor,'routing.organizeReserved',body,roles,()=>{throw new Error('Missing cached response');});
  const allQueue=await this.queue(actor,body.date),context=await this.routing.context(actor),batches=await dispatchBatches(this.db,actor,allQueue.orders);
  const replacing=body.replacesProposalId?batches.find(b=>b.id===body.replacesProposalId):null;
  if(body.replacesProposalId)ensure(replacing?.canManage&&!['APPROVED','DISCARDED','REPLACED'].includes(replacing.status),'INVALID_TRANSITION','Ese lote no está disponible para recalcular.');
  const held=batches.filter(b=>holdsBatchOrders(b)&&b.id!==body.replacesProposalId),claimed=new Set(held.flatMap(batchOrderIds));
  const scope=replacing?.scopeOrderIds??(replacing?batchOrderIds(replacing):null),requested=body.orderIds??scope;
  if(body.orderIds&&replacing)ensure(body.orderIds.every(id=>scope.includes(id)),'VALIDATION_ERROR','Elegí únicamente pedidos que pertenecen a la propuesta que estás actualizando.');
  if(body.orderIds&&!replacing)ensure(body.orderIds.every(id=>allQueue.orders.some((o:Row)=>o.id===id)),'STALE_PLAN','Un pedido seleccionado ya no está reservado.');
  const queue={...allQueue,orders:allQueue.orders.filter((o:Row)=>(!requested||requested.includes(o.id))&&!claimed.has(o.id))},inputIds=queue.orders.map((o:Row)=>o.id);
  ensure(queue.date>=queue.today||body.startAt,'VALIDATION_ERROR','Elegí hoy o una fecha futura para la salida. Los pedidos atrasados se incluyen automáticamente.');
  const preservedSchedule=replacing&&Date.parse(replacing.schedule.startAt)>Date.now()?replacing.schedule:null;
  const start=automaticSchedule?.startAt??body.startAt??preservedSchedule?.startAt??(queue.date===queue.today?new Date().toISOString():morning(queue.date,queue.timezone));
  const end=automaticSchedule?.endAt??body.endAt??preservedSchedule?.endAt??new Date(Date.parse(start)+10*3600000).toISOString();
  const locationSuggestions:Row[]=[],pending:Row[]=[],plans:Row[]=[],merges:NonNullable<Awaited<ReturnType<typeof prepareAppend>>>[]=[],proposedRoutes:Row[]=[],usedVehicles=new Set<string>(),usedDrivers=new Set<string>();
  const planningPoints=new Map<string,{latitude:number;longitude:number}>();
  const reviews=queue.orders.filter(o=>o.restrictions).map(o=>({orderId:o.id,text:o.restrictions}));
  const groups=new Map<string,Row[]>();
  for(const order of queue.orders){
   const circuit=deliveryBlock(order.delivery_provider);
   const reason=circuit?.reason??(!order.locationId?'La reserva está repartida entre sectores; consolidá la mercadería antes de organizar':!context.locations.some(l=>l.id===order.locationId)?'Depósito inactivo':!context.points.some(p=>p.kind==='LOCATION'&&p.id===order.locationId)?'Configurar ubicación del depósito en Mi empresa':null);
   if(reason){pending.push({...order,reason,...(circuit?{reasonCode:circuit.reasonCode}:{})});continue;}
   groups.set(order.locationId,[...(groups.get(order.locationId)??[]),order]);
  }
  for(const [locationId,group] of groups){
   const orders:Row[]=[],deadline=Date.now()+45000;
   for(const order of group){
    let locationFailure:Row|null=null;
    let point=await this.db.one("SELECT latitude,longitude FROM routing_points WHERE org_id=? AND entity_kind='ORDER' AND entity_id=? AND address=?",actor.orgId,order.id,order.destination);
    if(!point&&Date.now()<deadline){try{const matches=await this.routing.search(actor,{address:order.destination});const exact=matches.length===1&&matches[0].addressRank>=30&&!matches[0].approximate;const candidate=exact?matches[0]:matches.find(m=>m.precision==='STREET'||m.precision==='AREA'&&m.addressRank>=16);
     if(candidate){point=await this.db.one('SELECT CAST(? AS REAL) AS latitude,CAST(? AS REAL) AS longitude',candidate.latitude,candidate.longitude);planningPoints.set(order.id,{latitude:point!.latitude,longitude:point!.longitude});locationSuggestions.push({id:order.id,reference:order.external_id,recipientName:order.recipient_name,destination:order.destination,updatedAt:order.updated_at,label:candidate.name,...point,precision:exact?'EXACT':candidate.precision});}
    }catch(error){if((error as {code?:string}).code!=='VALIDATION_ERROR')locationFailure={reason:'El buscador de ubicaciones no respondió. Reintentá organizar sin modificar la reserva.',reasonCode:'LOCATION_SERVICE_UNAVAILABLE'};}}
    else if(!point)locationFailure={reason:'La búsqueda de esta ubicación quedó pendiente. Volvé a organizar para continuar.',reasonCode:'LOCATION_SEARCH_PENDING'};
    if(point)orders.push(order);else pending.push({...order,...(locationFailure??{reason:'No encontramos una referencia cercana; revisá la dirección para incluir este pedido',reasonCode:'MISSING_DELIVERY_LOCATION'})});
   }
   const candidates=await this.db.all("SELECT id,vehicle_id,driver_id FROM routes WHERE org_id=? AND state IN('DRAFT','READY') AND start_at<? AND end_at>? ORDER BY start_at,id",actor.orgId,end,start);
   const freeVehicles=await Promise.all(context.vehicles.map(async v=>!usedVehicles.has(v.id)&&await this.free(actor,'vehicle_id',v.id,start,end,held))),freeDrivers=await Promise.all(context.drivers.map(async d=>!usedDrivers.has(d.id)&&await this.free(actor,'driver_id',d.id,start,end,held)));
   const hasSpareCrew=freeVehicles.some(Boolean)&&freeDrivers.some(Boolean);
   for(const route of candidates){
    if(hasSpareCrew)break;
    if(!orders.length)break;if(usedVehicles.has(route.vehicle_id)||usedDrivers.has(route.driver_id))continue;
    if(held.some(b=>b.status==='PENDING'&&Date.parse(b.schedule.startAt)<Date.parse(end)&&Date.parse(b.schedule.endAt)>Date.parse(start)&&b.proposedRoutes.some((r:Row)=>r.vehicleId===route.vehicle_id||r.driverId===route.driver_id)))continue;
    const merge=await prepareAppend(this.db,this.routing,actor,route.id,locationId,orders.map(o=>o.id),reviews,planningPoints);
    if(merge){merges.push(merge);proposedRoutes.push({existingRouteId:merge.routeId,name:merge.name,startAt:merge.startAt,endAt:merge.endAt,durationSeconds:merge.durationSeconds,vehicleId:merge.vehicleId,driverId:merge.driverId,plate:merge.plate,driverName:merge.driverName,stops:merge.accepted.map(o=>({orderId:o.id,reference:o.external_id,recipientName:o.recipient_name,destination:o.destination,instructions:o.restrictions,lines:o.lines})),existingOrders:merge.sequence.length-merge.accepted.length});usedVehicles.add(route.vehicle_id);usedDrivers.add(route.driver_id);for(const accepted of merge.accepted){const i=orders.findIndex(o=>o.id===accepted.id);if(i>=0)orders.splice(i,1);}}
   }
   for(let offset=0;offset<orders.length;offset+=80){
    const batch=orders.slice(offset,offset+80),fleet:Array<{vehicleId:string;driverId:string}>=[];
    const drivers=[];
    for(const driver of context.drivers)if(!usedDrivers.has(driver.id)&&await this.free(actor,'driver_id',driver.id,start,end,held))drivers.push(driver);
    for(const vehicle of context.vehicles){
     if(fleet.length===8)break;
     if(usedVehicles.has(vehicle.id)||!await this.free(actor,'vehicle_id',vehicle.id,start,end,held))continue;
     const preferred=context.defaults.fleet.find(f=>f.vehicleId===vehicle.id)?.driverId;
     const driver=drivers.find(d=>d.id===preferred&&!fleet.some(f=>f.driverId===d.id))??drivers.find(d=>!fleet.some(f=>f.driverId===d.id));
     if(driver)fleet.push({vehicleId:vehicle.id,driverId:driver.id});
    }
    if(!fleet.length){pending.push(...batch.map(o=>({...o,reason:'No hay camión y chofer disponibles para esta salida',reasonCode:'FLEET_UNAVAILABLE'})));continue;}
    const plan=await this.routing.preview(actor,{date:queue.date,locationId,orderIds:batch.map(o=>o.id),reservedOnly:true,reviewedInstructions:reviews,startAt:start,endAt:end,fleet,allowUnknownCapacity:true},planningPoints);
    pending.push(...plan.pending);
    if(plan.id&&plan.routes.length){plans.push(plan);for(const route of plan.routes){proposedRoutes.push({...route,planId:plan.id,capacityUnverified:plan.capacityUnverified});usedVehicles.add(route.vehicleId);usedDrivers.add(route.driverId);}}
   }
   // A free crew gets first choice. Append only the residual orders that it
   // could not carry, without changing a preparing truck's existing stops.
   if(hasSpareCrew)for(const route of candidates){
    if(usedVehicles.has(route.vehicle_id)||usedDrivers.has(route.driver_id))continue;
    if(held.some(b=>b.proposedRoutes.some((r:Row)=>{const slot=proposalWindow(b,r);return (r.vehicleId===route.vehicle_id||r.driverId===route.driver_id)&&slot.start<Date.parse(end)&&slot.end>Date.parse(start);})))continue;
    const residual=pending.filter(p=>orders.some(o=>o.id===p.id)).map(p=>p.id);if(!residual.length)break;
    const merge=await prepareAppend(this.db,this.routing,actor,route.id,locationId,residual,reviews,planningPoints);if(!merge)continue;
    merges.push(merge);proposedRoutes.push({existingRouteId:merge.routeId,name:merge.name,startAt:merge.startAt,endAt:merge.endAt,durationSeconds:merge.durationSeconds,vehicleId:merge.vehicleId,driverId:merge.driverId,plate:merge.plate,driverName:merge.driverName,stops:merge.accepted.map(o=>({orderId:o.id,reference:o.external_id,recipientName:o.recipient_name,destination:o.destination,instructions:o.restrictions,lines:o.lines})),existingOrders:merge.sequence.length-merge.accepted.length});usedVehicles.add(route.vehicle_id);usedDrivers.add(route.driver_id);
    for(const accepted of merge.accepted){const index=pending.findIndex(p=>p.id===accepted.id);if(index>=0)pending.splice(index,1);}
   }
  }
  if(!proposedRoutes.length&&!body.startAt&&!automaticSchedule&&pending.some(p=>p.reasonCode==='DELIVERY_WINDOW_OR_FLEET_LIMIT'||p.reason?.includes('Horario de entrega fuera'))){
   const day=new Intl.DateTimeFormat('en-CA',{timeZone:queue.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(start)),nextDay=new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10),nextStart=morning(nextDay,queue.timezone);
   // One bounded retry, retaining the original command body for safe retries.
   return this.organize(actor,input,{startAt:nextStart,endAt:new Date(Date.parse(nextStart)+10*3600000).toISOString()});
  }
  return domain.command(actor,'routing.organizeReserved',body,roles,async()=>{
   const current=await this.queue(actor,queue.date);
   ensure(batchScopeSignature(current.orders,inputIds)===fingerprint(queue.orders),'STALE_PLAN','Cambiaron las reservas mientras se organizaba. Volvé a organizar; no se aplicó una distribución parcial.');
   const latest=await dispatchBatches(this.db,actor,current.orders);
   ensure(!batchConflict({proposedRoutes,schedule:{startAt:start,endAt:end}},latest,body.replacesProposalId),'STALE_PLAN','Otro lote ya propone esos pedidos, camiones o choferes. Volvé a organizar los pendientes.');
   const departureDate=new Intl.DateTimeFormat('en-CA',{timeZone:queue.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(start));
   const nextDay=new Date(Date.parse((departureDate>queue.today?departureDate:queue.today)+'T00:00:00Z')+86400000).toISOString().slice(0,10),nextStart=morning(nextDay,queue.timezone);
   const nextDeparture=pending.some(p=>p.reason?.includes('Horario de entrega fuera')||p.reasonCode==='DELIVERY_WINDOW_OR_FLEET_LIMIT')?{startAt:nextStart,endAt:new Date(Date.parse(nextStart)+10*3600000).toISOString(),label:new Intl.DateTimeFormat('es-PY',{timeZone:queue.timezone,dateStyle:'short',timeStyle:'short'}).format(new Date(nextStart))}:null;
   const proposed=proposedRoutes.reduce((n,r)=>n+r.stops.length,0),selected=new Set(proposedRoutes.flatMap(r=>r.stops.map((s:Row)=>s.orderId)));
   const validUntil=Math.min(Date.now()+30*60000,...merges.map(m=>m.validUntil),...proposedRoutes.filter(r=>!r.existingRouteId).map(r=>Math.min(Date.parse(end)-r.durationSeconds*1000,...r.stops.map((s:Row)=>Date.parse(start)+(s.window[1]-s.arrivalSeconds)*1000))));
   return {id:body.commandId,optimizerVersion,scopeOrderIds:inputIds,scheduleReason:automaticSchedule?'Las ventanas de entrega de hoy no alcanzan. Se propone la próxima jornada para tu aprobación.':null,consideredFleet:[...new Map(plans.flatMap(p=>p.consideredFleet??[]).map((f:Row)=>[f.vehicleId,f])).values()],persistentBatch:true,replacesProposalId:proposed?body.replacesProposalId??null:null,date:queue.date,timezone:queue.timezone,queueSignature:fingerprint(queue.orders),selectedOrderSignature:batchScopeSignature(queue.orders,[...selected]),validUntil:new Date(validUntil).toISOString(),schedule:{startAt:start,endAt:end},locationSuggestions:locationSuggestions.filter(p=>selected.has(p.id)),nextDeparture,organized:0,routes:[],proposed,proposedRoutes,planIds:plans.map(p=>p.id),merges,pending};
  });
 }
 async approve(actor:Actor,input:unknown){
  const body=z.object({commandId:z.uuid(),proposalCommandId:z.uuid()}).strict().parse(input),domain=new Logistics(this.db);
  return domain.command(actor,'routing.approveReserved',body,roles,async()=>{
   const cached=await this.db.one("SELECT response FROM idempotency WHERE org_id=? AND command_id=? AND (actor_id=? OR ?='ADMIN') AND operation='routing.organizeReserved'",actor.orgId,body.proposalCommandId,actor.id,actor.role);
   ensure(cached,'NOT_FOUND','La propuesta no está disponible para tu cuenta. Volvé a organizar.',404);
   const proposal=JSON.parse(cached.response);
   const previous=await this.db.all("SELECT response FROM idempotency WHERE org_id=? AND operation='routing.approveReserved' AND response LIKE ?",actor.orgId,'%'+body.proposalCommandId+'%');
   const applied=previous.map(p=>JSON.parse(p.response)).find(p=>p.proposalCommandId===body.proposalCommandId);if(applied)return applied;
   ensure(proposal.proposedRoutes?.length&&Date.parse(proposal.validUntil)>Date.now(),'STALE_PLAN','La propuesta venció o no contiene camiones. Volvé a organizar.');
   const current=await this.queue(actor,proposal.date),batches=await dispatchBatches(this.db,actor,current.orders),batch=batches.find(b=>b.id===proposal.id);
   ensure(batch?.status==='PENDING','STALE_PLAN','Este lote cambió, se descartó o se superpone con otro. Revisá sus lotes y volvé a calcular.');
   const selected=batchOrderIds(proposal);
   ensure(proposal.selectedOrderSignature?batchScopeSignature(current.orders,selected)===proposal.selectedOrderSignature:selected.every(id=>current.orders.some((o:Row)=>o.id===id)),'STALE_PLAN','Cambiaron los pedidos o sus indicaciones. Volvé a organizar antes de aprobar.');
   if(proposal.locationSuggestions.length)await confirmDispatchLocations(this.db,actor,{commandId:randomUUID(),proposalCommandId:body.proposalCommandId,orderIds:proposal.locationSuggestions.map((p:Row)=>p.id)});
   const routes:Row[]=[];
   for(const merge of proposal.merges)routes.push(await applyAppend(this.db,actor,merge));
   for(const planId of proposal.planIds){const result=await this.routing.apply(actor,{commandId:randomUUID(),planId},true),selected=proposal.proposedRoutes.filter((r:Row)=>r.planId===planId);routes.push(...result.routes.map((r:Row,i:number)=>({...r,plate:selected[i].plate,driverName:selected[i].driverName,stops:selected[i].stops})));}
   return {id:body.commandId,proposalCommandId:body.proposalCommandId,organized:proposal.proposed,routes,pending:proposal.pending,readyForLoading:true};
  });
 }
 async discard(actor:Actor,input:unknown){
  const body=z.object({commandId:z.uuid(),proposalCommandId:z.uuid()}).strict().parse(input),domain=new Logistics(this.db);
  return domain.command(actor,'routing.discardReserved',body,roles,async()=>{
   const current=await this.queue(actor),batch=(await dispatchBatches(this.db,actor,current.orders)).find(b=>b.id===body.proposalCommandId);
   ensure(batch?.canManage,'NOT_FOUND','No encontramos ese lote para tu cuenta.',404);ensure(batch.status!=='APPROVED','INVALID_TRANSITION','El lote ya fue aprobado. Gestioná sus pedidos desde el camión.');
   return {id:body.commandId,proposalCommandId:body.proposalCommandId,discarded:true,reservationsPreserved:true};
  });
 }
}
