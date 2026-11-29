import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { authorize, type Actor } from './auth.ts';
import type { Database } from './database.ts';
import { Logistics } from './domain.ts';
import { ensure } from './errors.ts';
import { serviceModes } from '../shared/service-mode.ts';

export function requireCommercialCustomer(actor: Actor) {
    if (actor.role === 'CUSTOMER') {
        ensure(actor.clientId && actor.serviceMode === 'COMMERCIAL', 'FORBIDDEN',
            'Esta función requiere Comercial y fulfillment.', 403);
    }
    return actor;
}

const input = z.object({ serviceMode: z.enum(serviceModes), commandId: z.uuid().optional() }).strict();

export async function setClientServiceMode(store: Database, actor: Actor, clientId: string, body: unknown) {
    authorize(actor, ['ADMIN']);
    const id = z.uuid().parse(clientId);
    const { serviceMode, commandId = randomUUID() } = input.parse(body);
    const result = await new Logistics(store).command(actor, 'client.service_mode', {id,serviceMode,commandId}, ['ADMIN'], async () => {
        const client = await store.one('SELECT service_mode FROM clients WHERE org_id=? AND id=? AND archived_at IS NULL', actor.orgId, id);
        ensure(client, 'NOT_FOUND', 'Cliente no disponible.', 404);
        const state = {before:client.service_mode,after:serviceMode};
        if (client.service_mode === serviceMode) return { id, serviceMode, state };
        if (serviceMode === 'LOGISTICS') {
            const transfer = await store.one(`SELECT 1 FROM merchant_transfers
                WHERE org_id=? AND client_id=? AND state IN ('PREPARED','TRANSIT','DIFFERENCE') LIMIT 1`, actor.orgId, id);
            const sale = await store.one(`SELECT 1 FROM sales s
                LEFT JOIN inventory_orders o ON o.id=s.order_id AND o.org_id=s.org_id AND o.client_id=s.client_id
                WHERE s.org_id=? AND s.client_id=? AND (
                    s.state IN ('QUOTED','AWAITING_PAYMENT') OR s.payment_state='REFUND_PENDING'
                    OR (s.state='CONFIRMED' AND (o.status IS NULL OR o.status NOT IN ('DELIVERED','CANCELLED')))
                ) LIMIT 1`, actor.orgId, id);
            ensure(!transfer && !sale, 'INVALID_TRANSITION',
                'Resolvé los traslados, ventas o reembolsos pendientes antes de cambiar la modalidad.', 409);
        }
        await store.run('UPDATE clients SET service_mode=?,commercial_portal=0 WHERE org_id=? AND id=?', serviceMode, actor.orgId, id);
        return { id, serviceMode, state };
    });
    return { id:result.id, serviceMode:result.serviceMode };
}

export async function requireCommercialPortal(store: Database, actor: Actor) {
    ensure(actor.clientId, 'FORBIDDEN', 'Se requiere un comercio.', 403);
    const client = await store.one("SELECT commercial_portal FROM clients WHERE org_id=? AND id=? AND archived_at IS NULL AND service_mode='COMMERCIAL'", actor.orgId, actor.clientId);
    ensure(client?.commercial_portal === 1, 'FORBIDDEN', 'Portal comercial sin habilitar.', 403);
    return actor;
}

export async function setCommercialPortal(store: Database, actor: Actor, clientId: string, body: unknown) {
    authorize(actor, ['ADMIN']);
    const id = z.uuid().parse(clientId);
    const {enabled, commandId = randomUUID()} = z.object({enabled:z.boolean(),commandId:z.uuid().optional()}).strict().parse(body);
    return new Logistics(store).command(actor, 'client.commercial_portal', {id,enabled,commandId}, ['ADMIN'], async () => {
        const client = await store.one('SELECT service_mode,commercial_portal FROM clients WHERE org_id=? AND id=? AND archived_at IS NULL', actor.orgId, id);
        ensure(client, 'NOT_FOUND', 'Cliente no disponible.', 404);
        ensure(!enabled || client.service_mode === 'COMMERCIAL', 'INVALID_TRANSITION', 'Seleccioná Comercial y fulfillment antes de habilitar este panel.', 409);
        await store.run('UPDATE clients SET commercial_portal=? WHERE org_id=? AND id=?', Number(enabled), actor.orgId, id);
        return {id, commercialPortal:enabled, state:{before:client.commercial_portal===1,after:enabled}};
    });
}
