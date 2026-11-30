import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { hash, type Actor } from './auth.ts';
import type { Database } from './database.ts';
import { ensure } from './errors.ts';

export const zoneCode = z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,79}$/);
const provider = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/);
const scope = z.object({orgId:z.uuid(),clientId:z.uuid()});
const identity = scope.extend({id:z.uuid(),tokenHash:z.string().regex(/^[a-f0-9]{64}$/)});
const credential = z.discriminatedUnion('kind',[
  identity.extend({kind:z.literal('CHECKOUT')}).strict(),
  identity.extend({kind:z.literal('FISCAL')}).strict(),
  identity.extend({kind:z.literal('PAYMENT'),provider}).strict(),
]);
const policy = scope.extend({
  reservationMinutes:z.number().int().min(1).max(2_147_483_647),
  zones:z.array(z.object({code:zoneCode,freightPyg:z.number().int().min(0).max(1_000_000_000)}).strict()).min(1),
}).strict();
export type SalesPolicy = z.infer<typeof policy>;
export interface SalesActor extends Actor {
  integration?: {kind:'CHECKOUT'|'FISCAL'} | {kind:'PAYMENT';provider:string};
}

function configured<T>(schema:z.ZodType<T>, raw:string|undefined):T|undefined {
  try {
    const parsed=schema.safeParse(JSON.parse(raw??'[]'));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function salesPolicy(orgId:string,clientId:string) {
  const policies=configured(z.array(policy),process.env.NEXORA_SALES_POLICIES);
  const matches=policies?.filter(item=>item.orgId===orgId && item.clientId===clientId);
  if (matches?.length!==1) return undefined;
  const [match]=matches;
  if (new Set(match.zones.map(zone=>zone.code)).size===match.zones.length) return match;
}

export async function salesActor(store:Database,authorization:string|undefined,kind:'CHECKOUT'|'PAYMENT'|'FISCAL'):Promise<SalesActor> {
  const credentials=configured(z.array(credential),process.env.NEXORA_SALES_CREDENTIALS);
  const token=/^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(authorization??'')?.[1];
  const digest=Buffer.from(hash(token??''),'hex');
  const matches=credentials?.filter(key=>timingSafeEqual(Buffer.from(key.tokenHash,'hex'),digest));
  const key=matches?.length===1 ? matches[0] : undefined;
  ensure(token && key?.kind===kind && credentials?.filter(item=>item.id===key.id).length===1,
    'FORBIDDEN','Integración no autorizada.',401);
  return resolveIntegration(store,key);
}

// Match the server-side checkout principal again for every signed-in merchant or product link.
export async function merchantCheckout(store:Database,orgId:string,clientId:string,integrationId?:string) {
  const credentials=configured(z.array(credential),process.env.NEXORA_SALES_CREDENTIALS);
  const keys=credentials?.filter(k=>k.kind==='CHECKOUT' && k.orgId===orgId && k.clientId===clientId && (!integrationId || k.id===integrationId));
  ensure(keys?.length===1 && credentials?.filter(k=>k.id===keys[0].id).length===1,'FORBIDDEN','Falta una integración checkout vigente para el comercio.',403);
  return resolveIntegration(store,keys[0]);
}

async function resolveIntegration(store:Database,key:z.infer<typeof credential>):Promise<SalesActor> {
  ensure(await store.one("SELECT id FROM users WHERE org_id=? AND id=? AND role='OPERATIONS' AND enabled=0",key.orgId,key.id),
    'FORBIDDEN','Integración no autorizada.',401);
  const client = await store.one('SELECT service_mode FROM clients WHERE org_id=? AND id=? AND archived_at IS NULL',key.orgId,key.clientId);
  ensure(client && (key.kind !== 'CHECKOUT' || client.service_mode === 'COMMERCIAL'),
    'FORBIDDEN','Integración no autorizada.',401);
  return {id:key.id,orgId:key.orgId,clientId:key.clientId,role:'OPERATIONS',name:'Integración comercial',driverId:null,
    integration:key.kind==='PAYMENT'?{kind:key.kind,provider:key.provider}:{kind:key.kind}};
}
