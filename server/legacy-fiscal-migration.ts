import type { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const fiscalTables = ['fiscal_invoice_sequences','fiscal_invoices','fiscal_sale_data'];
const legacyVersions = [...Array.from({length:27},(_,index)=>index+1),29].join(',');
const normalize = (sql:string) => sql.replace(/\s+/g,' ').trim().replace(/;$/,'').toLowerCase();
const ambiguous = () => new Error('Migración fiscal 29 ambigua: revisar una copia de la base; no se modificaron sus datos.');

/** Called inside Store's startup transaction, before either migration 29 or 30. */
export function reconcileLegacyFiscalSqlite(db:DatabaseSync):boolean {
  const versions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(row=>Number(row.version));
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row=>String(row.name));
  const fiscal = tables.filter(name=>name.startsWith('fiscal_'));
  const procurement = tables.some(name=>name.startsWith('procurement_'));
  const v29=versions.includes(29), v30=versions.includes(30);
  if (!fiscal.length) {
    if (v30 || (v29 && !procurement) || (procurement && !v29)) throw ambiguous();
    return false;
  }
  if (fiscal.join(',')!==fiscalTables.join(',')) throw ambiguous();
  if (v30) {
    if (v29!==procurement) throw ambiguous();
    return false;
  }
  if (procurement || !v29 || versions.join(',')!==legacyVersions) throw ambiguous();
  // Recognize only the exact development schema that originally used version 29.
  // The canonical 30 file has identical DDL; only its version assignment changed.
  const statements=readFileSync(new URL('./migrations/030_fiscal_invoices.sql',import.meta.url),'utf8').split(';').filter(sql=>sql.trim());
  for (const sql of statements) {
    const name=/CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+(\w+)/i.exec(sql)?.[1];
    const stored=name && db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(name)?.sql;
    if (!stored || normalize(String(stored))!==normalize(sql)) throw ambiguous();
  }
  const result=db.prepare('UPDATE schema_migrations SET version=30 WHERE version=29').run();
  if (result.changes!==1) throw ambiguous();
  return true;
}
