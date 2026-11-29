import { randomUUID } from 'node:crypto';
import type { Database } from './database.ts';
import { ensure } from './errors.ts';
import type { SalesActor } from './sales-config.ts';

const nanosPerUsd = 1_000_000_000;
const outputLimit = 400;
const inputLimit = 16_384;
const inputMargin = 256;
// Standard tier, global endpoint, short context and explicit cache disabled.
const inputRate = 100;
const outputRate = 500;
const monthFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Asuncion', year: 'numeric', month: '2-digit',
});

function monthOf(date: Date) {
  const parts = monthFormat.formatToParts(date);
  return parts.find(part => part.type === 'year')!.value + '-' + parts.find(part => part.type === 'month')!.value;
}

export const commercialMaxOutputTokens = outputLimit;

export class CommercialBudget {
  private readonly store: Database;
  private readonly orgId: string;
  private readonly clientId: string;
  private readonly clock: () => Date;

  constructor(store: Database, actor: SalesActor, clock: () => Date = () => new Date()) {
    ensure(actor.integration?.kind === 'CHECKOUT' && actor.clientId,
      'FORBIDDEN', 'Integración no autorizada.', 403);
    this.store = store;
    this.orgId = actor.orgId;
    this.clientId = actor.clientId;
    this.clock = clock;
  }

  private async total(month: string) {
    const row = await this.store.one(
      'SELECT COALESCE(SUM(COALESCE(charged_nanos,reserved_nanos)),0) AS total FROM manu_usage WHERE org_id=? AND client_id=? AND month=?',
      this.orgId, this.clientId, month,
    );
    return Number(row!.total);
  }

  private async limit(lock = false) {
    const suffix = lock && this.store.kind === 'postgres' ? ' FOR UPDATE' : '';
    const row = await this.store.one('SELECT monthly_cents FROM manu_settings WHERE org_id=? AND client_id=?' + suffix, this.orgId, this.clientId);
    return Number(row?.monthly_cents ?? 0) * 10_000_000;
  }

  private ensureAvailable(total: number, needed: number, monthlyLimit: number) {
    ensure(total + needed <= monthlyLimit, 'BOT_BUDGET_EXHAUSTED',
      'El comercio alcanzó el tope mensual de IA. Podés consultar la cobertura por separado.', 429);
  }

  async check() {
    this.ensureAvailable(await this.total(monthOf(this.clock())), (1 + inputMargin) * inputRate + outputLimit * outputRate, await this.limit());
  }

  async reserve(inputTokens: number) {
    ensure(Number.isSafeInteger(inputTokens) && inputTokens > 0 && inputTokens + inputMargin <= inputLimit,
      'BOT_INPUT_LIMIT', 'La consulta supera el tamaño admitido por el asistente.', 422);
    const reserved = (inputTokens + inputMargin) * inputRate + outputLimit * outputRate;
    return this.store.transaction(async () => {
      const month = monthOf(this.clock());
      const limit = await this.limit(true);
      this.ensureAvailable(await this.total(month), reserved, limit);
      const id = randomUUID();
      await this.store.run(
        'INSERT INTO manu_usage(id,org_id,client_id,month,reserved_nanos) VALUES(?,?,?,?,?)',
        id, this.orgId, this.clientId, month, reserved,
      );
      return { id, reserved };
    });
  }

  async settle(reservation: { id: string; reserved: number }, inputTokens: number, outputTokens: number) {
    const charged = inputTokens * inputRate + outputTokens * outputRate;
    await this.store.run(
      'UPDATE manu_usage SET input_tokens=?,output_tokens=?,charged_nanos=? WHERE id=? AND org_id=? AND client_id=? AND charged_nanos IS NULL',
      inputTokens, outputTokens, charged, reservation.id, this.orgId, this.clientId,
    );
    // Persist atypical usage before failing so a subsequent request sees the debit.
    ensure(charged <= reservation.reserved, 'BOT_BUDGET_USAGE_MISMATCH',
      'El proveedor informó un consumo superior a la reserva.', 503);
  }

  async summary() {
    const month = monthOf(this.clock());
    const total = await this.total(month);
    const monthlyLimit = await this.limit();
    return {
      month, limitUsd: monthlyLimit / nanosPerUsd,
      committedUsd: total / nanosPerUsd,
      remainingUsd: Math.max(0, monthlyLimit - total) / nanosPerUsd,
      warning: total >= monthlyLimit * 0.8,
    };
  }
}
