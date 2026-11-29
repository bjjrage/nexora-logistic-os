import type { Database } from './database.ts';
import { ensure } from './errors.ts';
import type { SalesActor } from './sales-config.ts';

const normalize = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const stopWords = new Set(['a', 'al', 'con', 'de', 'del', 'el', 'en', 'la', 'las', 'los', 'para', 'por', 'que', 'un', 'una', 'y']);

export async function searchCommercialKnowledge(store: Database, actor: SalesActor, query: string) {
  ensure(actor.integration?.kind === 'CHECKOUT' && actor.clientId,
    'FORBIDDEN', 'Integración no autorizada.', 403);
  const phrase = normalize(query);
  const terms = [...new Set(phrase.split(' ').filter(word => word.length > 1 && !stopWords.has(word)))];
  if (!phrase) return [];

  // Project one version per product from the durable NX-02 feed in a single snapshot.
  // Apply the tombstone filter after selecting the latest version.
  const rows = await store.all([
    'WITH latest AS (SELECT MAX(version) AS version FROM catalog_changes WHERE org_id=? AND client_id=? GROUP BY product_id)',
    'SELECT CAST(c.version AS TEXT) AS version,c.sku,c.name,c.variant,c.variant_group,c.description,c.sale_terms',
    "FROM latest JOIN catalog_changes c ON c.version=latest.version WHERE c.operation='UPSERT'",
  ].join(' '), actor.orgId, actor.clientId);

  return rows.map(row => {
    const identity = normalize([row.sku, row.name, row.variant, row.variant_group].filter(Boolean).join(' '));
    const body = normalize([row.description, row.sale_terms].filter(Boolean).join(' '));
    const identityWords = new Set(identity.split(' '));
    const bodyWords = new Set(body.split(' '));
    const score = terms.reduce((rank, term) => rank + (identityWords.has(term) ? 3 : bodyWords.has(term) ? 1 : 0),
      normalize(row.sku) === phrase ? 100 : 0);
    return { row, score };
  }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || a.row.sku.localeCompare(b.row.sku))
    .slice(0, 5).map(({ row }) => ({
      source: 'NX-02', version: String(row.version), sku: row.sku, name: row.name,
      variant: row.variant, variantGroup: row.variant_group,
      description: row.description?.slice(0, 500) ?? null,
      saleTerms: row.sale_terms?.slice(0, 300) ?? null,
    }));
}
