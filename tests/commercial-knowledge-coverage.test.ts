import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveCommercialCoverage } from '../server/commercial-coverage.ts';
import { searchCommercialKnowledge } from '../server/commercial-knowledge.ts';
import { Store } from '../server/db.ts';
import type { SalesActor } from '../server/sales-config.ts';
import { Sales } from '../server/sales.ts';

const checkout = (orgId: string = randomUUID()): SalesActor => ({
  id: randomUUID(), orgId, clientId: randomUUID(), name: 'Integración QA',
  role: 'OPERATIONS', driverId: null, integration: { kind: 'CHECKOUT' },
});

test('NX-04 RAG: consume la última versión, elimina bajas y aísla comercio y organización', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const first = checkout();
  const second = checkout(first.orgId);
  const third = checkout();
  for (const orgId of [first.orgId, third.orgId]) {
    await store.run('INSERT INTO organizations(id,name,timezone) VALUES(?,?,?)', orgId, 'QA', 'America/Asuncion');
  }
  for (const actor of [first, second, third]) {
    await store.run('INSERT INTO clients(id,org_id,name) VALUES(?,?,?)', actor.clientId!, actor.orgId, actor.clientId!);
  }
  const now = new Date().toISOString();
  async function product(actor: SalesActor, name: string, description: string) {
    const id = randomUUID();
    await store.run(
      'INSERT INTO inventory_products(id,org_id,client_id,sku,name,tracking,description,sale_terms,price_pyg,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      id, actor.orgId, actor.clientId!, 'FARO-QA', name, 'QUANTITY', description, 'Garantía de prueba', 1000, now, now,
    );
    return id;
  }
  const id = await product(first, 'Lámpara A', 'Iluminación regulable');
  await product(second, 'Lámpara B', 'Iluminación de vitrina');
  await product(third, 'Lámpara C', 'Iluminación de escritorio');

  const [original] = await searchCommercialKnowledge(store, first, 'lampara');
  assert.equal(original.name, 'Lámpara A');
  assert.equal(original.saleTerms, 'Garantía de prueba');
  assert.equal('pricePyg' in original, false);
  assert.deepEqual(await searchCommercialKnowledge(store, first, 'vitrina escritorio'), []);
  assert.equal((await searchCommercialKnowledge(store, second, 'FARO-QA'))[0].name, 'Lámpara B');
  assert.equal((await searchCommercialKnowledge(store, third, 'FARO-QA'))[0].name, 'Lámpara C');
  await assert.rejects(searchCommercialKnowledge(store, { ...first, integration: undefined }, 'lámpara'), { code: 'FORBIDDEN' });

  await store.run('UPDATE inventory_products SET sku=?,description=? WHERE id=? AND org_id=?', 'REVISADO', 'LED cálido', id, first.orgId);
  const [changed] = await searchCommercialKnowledge(store, first, 'calido');
  assert.equal(changed.sku, 'REVISADO');
  assert(BigInt(changed.version) > BigInt(original.version));
  assert.deepEqual(await searchCommercialKnowledge(store, first, 'FARO-QA'), []);
  await store.run('UPDATE inventory_products SET active=0 WHERE id=? AND org_id=?', id, first.orgId);
  assert.deepEqual(await searchCommercialKnowledge(store, first, 'REVISADO'), []);
  await store.run('UPDATE inventory_products SET active=1 WHERE id=? AND org_id=?', id, first.orgId);
  assert.equal((await searchCommercialKnowledge(store, first, 'REVISADO')).length, 1);
  await store.run('DELETE FROM inventory_products WHERE id=? AND org_id=?', id, first.orgId);
  assert.deepEqual(await searchCommercialKnowledge(store, first, 'REVISADO'), []);
});

test('NX-04 zona: verifica dirección exacta, polígonos del comercio y flete vigente de NX-03', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const directory = await mkdtemp(join(tmpdir(), 'nexora-nx04-zones-'));
  t.after(async () => {
    await rm(join(directory, 'zones.json'), { force: true });
    await rmdir(directory);
  });
  const saved = new Map(['NEXORA_NX04_ZONES_FILE', 'NEXORA_SALES_POLICIES', 'ROUTING_NOMINATIM_URL']
    .map(key => [key, process.env[key]] as const));
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const file = join(directory, 'zones.json');
  const a = checkout(), b = checkout(a.orgId);
  const shape = (x: number, y: number, size: number) =>
    [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
  const polygon = (code: string, ...coordinates: number[][][]) =>
    ({ type: 'Feature', properties: { code }, geometry: { type: 'Polygon', coordinates } });
  const zone = polygon('CENTRO', shape(-58, -26, 1), shape(-57.8, -25.8, 0.1));
  const otherZone = {
    type: 'Feature', properties: { code: 'OTRO' },
    geometry: { type: 'MultiPolygon', coordinates: [[shape(-57.95, -25.95, 0.9)]] },
  };
  const merchant = (actor: SalesActor, features: object[]) => ({
    orgId: actor.orgId, clientId: actor.clientId, coverage: { type: 'FeatureCollection', features },
  });
  async function configure(aFeatures: object[]) {
    await writeFile(file, JSON.stringify({ source: 'INE', version: 'revision-qa', merchants: [
      merchant(a, aFeatures), merchant(b, [otherZone]),
    ] }));
  }
  await configure([zone]);
  process.env.NEXORA_NX04_ZONES_FILE = file;
  process.env.NEXORA_SALES_POLICIES = JSON.stringify([a, b].map((actor, index) => ({
    orgId: actor.orgId, clientId: actor.clientId, reservationMinutes: 10,
    zones: [{ code: index === 0 ? 'CENTRO' : 'OTRO', freightPyg: index === 0 ? 12000 : 25000 }],
  })));
  const sales = new Sales(store);
  const body = { address: 'Av. Mariscal López 123, Asunción' };
  const hit = (lon: number, lat: number) => ({
    lon: String(lon), lat: String(lat), place_rank: 30, display_name: '123, Avenida Mariscal López, Asunción, Paraguay',
    address: { country_code: 'py', house_number: '123', road: 'Avenida Mariscal López' },
  });
  const exact = hit(-57.5, -25.5);
  assert.deepEqual(await resolveCommercialCoverage(sales, a, body, async () => [exact]), {
    coverageZone: 'CENTRO', freightPyg: 12000, reservationMinutes: 10, currency: 'PYG', zoneVersion: 'revision-qa',
  });
  assert.equal((await resolveCommercialCoverage(sales, b, body, async () => [exact])).freightPyg, 25000);
  await assert.rejects(resolveCommercialCoverage(sales, checkout(), body, async () => [exact]), { code: 'ZONE_CONFIG_UNAVAILABLE' });
  await assert.rejects(resolveCommercialCoverage(sales, a, body, async () => [hit(-57.75, -25.75)]), { code: 'OUTSIDE_COVERAGE' });
  await assert.rejects(resolveCommercialCoverage(sales, a, body, async () => [hit(-56, -25.5)]), { code: 'OUTSIDE_COVERAGE' });
  await assert.rejects(resolveCommercialCoverage(sales, a, body, async () => [hit(-58, -25.5)]), { code: 'ADDRESS_AMBIGUOUS' });
  await assert.rejects(resolveCommercialCoverage(sales, a, body, async () => [exact, hit(-57.6, -25.5)]), { code: 'ADDRESS_AMBIGUOUS' });
  await assert.rejects(resolveCommercialCoverage(sales, a, body, async () => [{ ...exact, place_rank: 26 }]), { code: 'ADDRESS_AMBIGUOUS' });
  await assert.rejects(resolveCommercialCoverage(sales, a, body, async () => [{
    ...exact, address: { ...exact.address, road: 'Otra calle' },
  }]), { code: 'ADDRESS_AMBIGUOUS' });
  await configure([zone, otherZone]);
  await assert.rejects(resolveCommercialCoverage(sales, a, body, async () => [exact]), { code: 'ADDRESS_AMBIGUOUS' });
  process.env.ROUTING_NOMINATIM_URL = 'https://nominatim.openstreetmap.org';
  await assert.rejects(resolveCommercialCoverage(sales, a, body), { code: 'GEOCODER_UNAVAILABLE' });
});
