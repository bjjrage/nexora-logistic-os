import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresStore } from '../server/postgres.ts';

test('PostgreSQL startup requires panel, sales, procurement 29, fiscal 30 and service mode 31', async () => {
  const verify = (versions: number[]) => PostgresStore.prototype.verify.call({
    all: async () => versions.map(version => ({ version })),
  } as unknown as PostgresStore);
  const integrated = [...Array.from({length:27},(_,index)=>index+1),29,30,31,32,33,34];
  await verify(integrated);
  // Neither the deployed main schema nor the old fiscal development ledger is ready.
  await assert.rejects(verify([...integrated.slice(0,23),29]), /migraciones esperadas/);
  await assert.rejects(verify(integrated.filter(version=>version!==30)), /migraciones esperadas/);
  await assert.rejects(verify(integrated.filter(version=>version!==29)), /migraciones esperadas/);
  await assert.rejects(verify(integrated.filter(version=>version!==17)), /migraciones esperadas/);
  await assert.rejects(verify(integrated.filter(version=>version!==31)), /migraciones esperadas/);
});
