import { resolve } from 'node:path';
import { Store } from './db.ts';
import { createApp } from './app.ts';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { PostgresStore } from './postgres.ts';
import type { Database } from './database.ts';
import {Diagnostics} from './observability.ts';
import {alertingSink} from './alerts.ts';
import { closeSentry, initializeSentry, reportServerError } from './sentry.ts';
import { startSaleExpiry } from './sales.ts';

if (existsSync('.env')) loadEnvFile('.env');
if(!process.env.RELEASE_SHA&&process.env.RAILWAY_GIT_COMMIT_SHA)process.env.RELEASE_SHA=process.env.RAILWAY_GIT_COMMIT_SHA;
initializeSentry();

const databasePath=process.env.DATABASE_PATH??resolve('.local/logistics.sqlite');
const provider=process.env.DATABASE_PROVIDER??'sqlite';
if(process.env.NODE_ENV==='production'&&provider!=='postgres')throw new Error('Producción requiere PostgreSQL; no se permite una base SQLite temporal.');
if(!['sqlite','postgres'].includes(provider)) throw new Error('DATABASE_PROVIDER inválido.');
const store:Database=provider==='postgres'?new PostgresStore(process.env.DATABASE_URL??'',process.env.DATABASE_SCHEMA??'nexora'):new Store(databasePath);
if(store instanceof PostgresStore) await store.verify();
const port=Number(process.env.PORT??3001);
const host=process.env.HOST??'127.0.0.1';
if(!Number.isInteger(port)||port<1||port>65535) throw new Error('PORT debe ser un puerto TCP válido.');
const diagnostics=new Diagnostics(alertingSink());
const server=createApp(store,undefined,undefined,diagnostics).listen(port,host,()=>diagnostics.emit('server.started',{host,port,database:store.kind}));
const stopSaleExpiry=startSaleExpiry(store,error=>{
    diagnostics.emit('sales.expiry.error',{errorType:error instanceof Error ? error.name : 'UnknownError'});
});
let stopping = false;
let handlingFatal = false;
const shutdown = () => {
    if (stopping || handlingFatal) return;
    stopping = true;
    setTimeout(() => process.exit(1), 10000).unref();
    server.close(async () => {
        await stopSaleExpiry();
        await store.close();
        if (handlingFatal) return;
        try {
            await closeSentry();
        } finally {
            if (!handlingFatal) process.exit(0);
        }
    });
    server.closeIdleConnections();
};
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
const fatal = (error: unknown) => {
    if (handlingFatal) return;
    handlingFatal = true;
    diagnostics.emit('server.fatal', { errorType: error instanceof Error ? error.name : 'UnknownError' });
    reportServerError(error, 'fatal');
    server.close();
    const exit = () => process.exit(1);
    const deadline = setTimeout(exit, 1000);
    const closing = closeSentry(750);
    if (closing) void closing.then(exit, exit);
    else deadline.unref();
};
process.on('uncaughtException',fatal);process.on('unhandledRejection',fatal);
