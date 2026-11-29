import pg from 'pg';
import { readFileSync } from 'node:fs';

const connection=process.env.PG_TEST_ADMIN_URL;
if (!connection) throw new Error('Falta PG_TEST_ADMIN_URL de la base local de desarrollo.');
const url=new URL(connection);
if (!['127.0.0.1','localhost'].includes(url.hostname) || !/^\/nexora_test[a-z0-9_]*$/.test(url.pathname)) {
  throw new Error('La reconciliación solo admite PostgreSQL local con nombre nexora_test.');
}
const db=new pg.Client({connectionString:url.toString()});
await db.connect();
try {
  await db.query('BEGIN');
  try {
    await db.query(readFileSync(new URL('./sql/reconcile-legacy-fiscal-29.sql',import.meta.url),'utf8'));
    await db.query('COMMIT');
  } catch(error) { await db.query('ROLLBACK'); throw error; }
  console.log('Reconciliación local verificada. Aplicar después las migraciones pendientes antes de iniciar la nueva versión.');
} finally { await db.end(); }
