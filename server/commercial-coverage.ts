import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { searchAddress } from './address-search.ts';
import { DomainError, ensure } from './errors.ts';
import type { Sales } from './sales.ts';
import { salesPolicy, zoneCode, type SalesActor } from './sales-config.ts';

const position = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const ring = z.array(position).min(4).refine(points => {
  const first = points[0], last = points.at(-1);
  return first && last && first[0] === last[0] && first[1] === last[1];
});
const polygon = z.array(ring).min(1);
const geometry = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Polygon'), coordinates: polygon }),
  z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(polygon).min(1) }),
]);
const feature = z.object({
  type: z.literal('Feature'),
  properties: z.object({ code: zoneCode }),
  geometry,
});
const zonesFile = z.object({
  source: z.enum(['INE','QA_SYNTHETIC']),
  version: z.string().trim().min(1).max(100),
  merchants: z.array(z.object({
    orgId: z.uuid(),
    clientId: z.uuid(),
    coverage: z.object({ type: z.literal('FeatureCollection'), features: z.array(feature).min(1) }),
  })),
});
const candidate = z.object({
  lat: z.string().trim().min(1).transform(Number).pipe(z.number().min(-90).max(90)),
  lon: z.string().trim().min(1).transform(Number).pipe(z.number().min(-180).max(180)),
  display_name: z.string().min(1),
  place_rank: z.number(),
  address: z.object({
    country_code: z.literal('py'), house_number: z.string().trim().min(1),
    road: z.string().optional(), pedestrian: z.string().optional(), residential: z.string().optional(),
  }),
});
const deliveryAddress = z.object({ address: z.string().trim().min(5).max(500) }).strict();

type Position = z.infer<typeof position>;
type Ring = z.infer<typeof ring>;
type Polygon = z.infer<typeof polygon>;
const ambiguous = () => new DomainError('ADDRESS_AMBIGUOUS', 'Indicá calle, número y ciudad para verificar la zona.', 422);
const streetName = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[^a-z0-9 ]/g, ' ').replace(/^(?:calle|avenida|av)\s+/, '').replace(/\s+/g, ' ').trim();

function locate([x, y]: Position, ring: Ring): 'inside' | 'outside' | 'boundary' {
  let inside = false;
  for (let i = 1; i < ring.length; i += 1) {
    const [ax, ay] = ring[i - 1];
    const [bx, by] = ring[i];
    const dx = bx - ax;
    const dy = by - ay;
    if (Math.abs((x - ax) * dy - (y - ay) * dx) <= 1e-9 * Math.hypot(dx, dy)
      && x >= Math.min(ax, bx) && x <= Math.max(ax, bx) && y >= Math.min(ay, by) && y <= Math.max(ay, by))
      return 'boundary';
    if ((ay > y) !== (by > y) && x < ax + (y - ay) * dx / dy) inside = !inside;
  }
  return inside ? 'inside' : 'outside';
}

function locateInPolygon(point: Position, [outer, ...holes]: Polygon) {
  const outerPosition = locate(point, outer);
  if (outerPosition !== 'inside') return outerPosition;
  const holePositions = holes.map(hole => locate(point, hole));
  if (holePositions.includes('boundary')) return 'boundary';
  return holePositions.includes('inside') ? 'outside' : 'inside';
}

async function merchantZones(actor: SalesActor) {
  const file = process.env.NEXORA_NX04_ZONES_FILE;
  ensure(file, 'ZONE_CONFIG_UNAVAILABLE', 'Falta configurar las zonas aprobadas.', 503);
  let config: z.infer<typeof zonesFile>;
  try {
    config = zonesFile.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch {
    throw new DomainError('ZONE_CONFIG_UNAVAILABLE', 'El archivo de zonas aprobadas no es válido.', 503);
  }
  ensure(config.source !== 'QA_SYNTHETIC' || (process.env.NODE_ENV !== 'production' && process.env.NEXORA_NX04_QA === '1'),
    'ZONE_CONFIG_UNAVAILABLE','La cobertura sintética solo está disponible en QA.',503);
  const matches = config.merchants.filter(item => item.orgId === actor.orgId && item.clientId === actor.clientId);
  ensure(matches.length === 1, 'ZONE_CONFIG_UNAVAILABLE', 'El comercio no tiene una configuración de zonas válida.', 503);
  const features = matches[0].coverage.features;
  ensure(new Set(features.map(item => item.properties.code)).size === features.length,
    'ZONE_CONFIG_UNAVAILABLE', 'El comercio tiene códigos de zona duplicados.', 503);
  return { version: config.version, features, source:config.source };
}

type GeocodeDelivery = (address: string, signal: AbortSignal) => Promise<unknown[]>;
function nominatimUrl() {
  const url = URL.parse(process.env.ROUTING_NOMINATIM_URL ?? '');
  ensure(url && ['127.0.0.1', '[::1]'].includes(url.hostname) && ['http:', 'https:'].includes(url.protocol)
    && !url.username && !url.password, 'GEOCODER_UNAVAILABLE', 'Configurá Nominatim en loopback.', 503);
  return url;
}

export async function commercialCoverageConfiguration(actor:SalesActor) {
  try {
    nominatimUrl();
    const {features,source}=await merchantZones(actor);
    const policy=actor.clientId&&salesPolicy(actor.orgId,actor.clientId);
    return policy && features.every(feature=>policy.zones.some(zone=>zone.code===feature.properties.code))?source:null;
  } catch(error) {
    if(error instanceof DomainError) return null;
    throw error;
  }
}

async function localNominatim(address: string, signal: AbortSignal): Promise<unknown[]> {
  const url=nominatimUrl();
  url.pathname = url.pathname.replace(/\/$/, '') + '/search';
  url.search = new URLSearchParams({
    q: address, format: 'jsonv2', countrycodes: 'py', addressdetails: '1', limit: '5', 'accept-language': 'es',
  }).toString();
  try {
    const response = await fetch(url, { redirect: 'error', signal, headers: { 'User-Agent': 'Nexora-Local/1.0' } });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Nominatim status');
    }
    return z.array(z.unknown()).max(5).parse(await response.json());
  } catch {
    throw new DomainError('GEOCODER_UNAVAILABLE', 'Nominatim local no pudo verificar la dirección.', 503);
  }
}

export async function resolveCommercialCoverage(sales: Sales, actor: SalesActor, body: unknown,
  geocode: GeocodeDelivery = localNominatim) {
  ensure(actor.integration?.kind === 'CHECKOUT' && actor.clientId,
    'FORBIDDEN', 'Integración no autorizada.', 403);
  const { address } = deliveryAddress.parse(body);
  const parts = address.split(',').map(part => part.trim()).filter(Boolean);
  const street = parts[0] ?? '';
  const locality = parts.at(/^paraguay$/i.test(parts.at(-1) ?? '') ? -2 : -1);
  const house = /\s+(?:(?:n[°ºo.]|nro\.?|número)\s*)?(\d+[a-z]?)$/i.exec(street);
  const roadName = streetName(street.slice(0, house?.index ?? 0));
  if (!house || !roadName || !locality || locality === street || /^https?:/i.test(street)) throw ambiguous();
  const { version, features } = await merchantZones(actor);

  const raw = await geocode(address, AbortSignal.timeout(5_000));
  const candidates = raw.flatMap(value => {
    const result = candidate.safeParse(value);
    if (!result.success || result.data.place_rank !== 30) return [];
    const address = result.data.address;
    if (address.house_number.toLowerCase() !== house[1].toLowerCase() ||
      streetName(address.road ?? address.pedestrian ?? address.residential ?? '') !== roadName) return [];
    return [{ name: result.data.display_name, addressRank: result.data.place_rank,
      latitude: result.data.lat, longitude: result.data.lon }];
  });
  const matches = await searchAddress(address, async query => query === address ? candidates : []);
  const distinct = new Map(matches.filter(match => !match.approximate)
    .map(match => [match.longitude + ':' + match.latitude, [match.longitude, match.latitude] as Position]));
  if (distinct.size !== 1) throw ambiguous();
  const [point] = distinct.values();
  const containing = features.filter(({ geometry }) => {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    const locations = polygons.map(shape => locateInPolygon(point, shape));
    if (locations.includes('boundary')) throw ambiguous();
    return locations.includes('inside');
  });
  if (containing.length > 1) throw ambiguous();
  ensure(containing.length === 1, 'OUTSIDE_COVERAGE', 'La dirección está fuera de cobertura.', 422);
  return { ...sales.coverage(actor, { zone: containing[0].properties.code }), zoneVersion: version };
}
