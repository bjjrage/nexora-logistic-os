import { useState, type FormEvent } from 'react';
import { api, customerData } from '../api';
import HelpTip from '../HelpTip';

type CatalogFields = {
  pricePyg: number | null; variantGroup: string | null; variant: string | null;
  description: string | null; saleTerms: string | null; active: boolean;
};
export type MerchantProduct = CatalogFields & {
  id: string; sku: string; name: string; unit: string; barcode?: string | null; updatedAt: string;
  ownQuantity: number | null; ownRevision: string | null;
  nexoraSellable?: number;
};
export type MerchantRow = {
  sku: string; name?: string; quantity?: number | null;
  catalog?: Partial<CatalogFields>;
  expected?: { id: string; name: string; revision: string | null; updatedAt?: string };
};
type Change = { sku: string; name: string; previousName: string | null; before: number | null; after: number | null; catalog: CatalogFields; changed: boolean };
type Preview = { token: string; changes: Change[] };
export type EditorAction = { mode: 'manual' | 'excel' | 'remove'; product?: MerchantProduct; stock?: boolean };

const post = <T,>(path: string, body: unknown) => api<T>(customerData + '/merchant/' + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'logistics-os' }, body: JSON.stringify(body),
});
const message = (error: unknown) => error instanceof Error ? error.message : 'No se pudo completar la carga.';
const guaranies = new Intl.NumberFormat('es-PY');
export const formatMerchantPrice = (price: number | null) => price == null ? '—' : '₲ ' + guaranies.format(price);

export default function MerchantEditor({ action, own, onClose, onSaved }: {
  action: EditorAction; own: boolean; onClose: () => void; onSaved: (count: number) => void;
}) {
  const product = action.product, remove = action.mode === 'remove', excel = action.mode === 'excel';
  const [sku, setSku] = useState(product?.sku ?? ''), [name, setName] = useState(product?.name ?? '');
  const [quantity, setQuantity] = useState(product?.ownQuantity?.toString() ?? '');
  const [price, setPrice] = useState(product?.pricePyg?.toString() ?? '');
  const [variantGroup, setVariantGroup] = useState(product?.variantGroup ?? ''), [variant, setVariant] = useState(product?.variant ?? '');
  const [description, setDescription] = useState(product?.description ?? ''), [saleTerms, setSaleTerms] = useState(product?.saleTerms ?? '');
  const [active, setActive] = useState(product?.active ?? true);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [review, setReview] = useState<{rows: MerchantRow[]; plan: Preview; commandId: string}>();
  const [file, setFile] = useState<File>();
  const [previewPage, setPreviewPage] = useState(0);
  const title = remove ? 'Eliminar del depósito propio' : excel ? 'Importar Excel' : action.stock ? 'Stock de depósito propio' : product ? 'Editar registro' : own ? 'Carga manual' : 'Nuevo producto';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (review) {
        const saved = await post<{count: number}>('save', { rows: review.rows, token: review.plan.token, commandId: review.commandId });
        onSaved(saved.count);
        return;
      }
      const row: MerchantRow = { sku, ...(name.trim() ? { name } : {}),
        ...(own ? {quantity: remove ? null : Number(quantity)} : {catalog:{
          pricePyg: price === '' ? null : Number(price), variantGroup: variantGroup.trim() || null, variant: variant.trim() || null,
          description: description.trim() || null, saleTerms: saleTerms.trim() || null, active,
        }}),
        ...(product ? {expected:{id:product.id,name:product.name,revision:product.ownRevision,updatedAt:product.updatedAt}} : {}) };
      const rows = excel && file ? await (await import('./merchant-sheet')).readSheet(file, own) : [row];
      const plan = await post<Preview>('preview', { rows });
      setReview({ rows, plan, commandId: crypto.randomUUID() }); setPreviewPage(0);
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }

  return <form className="merchant-editor" onSubmit={submit}>
    <div className="card-header"><div className="help-label"><h3>{review ? 'Revisar cambios' : title}</h3>
      <HelpTip label={title}>{own ? 'Cantidad final por SKU en tu depósito. El stock bajo custodia de NEXORA se gestiona por recepción.' : 'Cada variante tiene su propio SKU. Usá el mismo grupo para reunirlas. El precio se carga en guaraníes enteros y el catálogo conserva las existencias.'}</HelpTip>
    </div></div>
    <fieldset disabled={busy}>
      {!review && (excel ? <div className="merchant-fields">
        <label>Planilla Excel<input required type="file" accept=".xlsx" onChange={e => setFile(e.target.files?.[0])} /></label>
        <button type="button" className="button button-secondary" onClick={() => void import('./merchant-sheet').then(m => m.downloadTemplate(own)).catch(e => setError(message(e)))}>Descargar plantilla</button>
      </div> : remove ? <p>Se quitará {product?.name} ({product?.sku}) del depósito propio. Cantidad actual: {product?.ownQuantity}.</p> : <div className="merchant-fields">
        <label>SKU<input required maxLength={100} value={sku} readOnly={!!product} onChange={e => setSku(e.target.value)} /></label>
        <label>Producto<input required={!own} maxLength={500} value={name} placeholder={own ? 'Nombre si el SKU es nuevo' : undefined} onChange={e => setName(e.target.value)} /></label>
        {own ? <label>Cantidad final<input type="number" min={0} max={1000000000} step={1} required value={quantity} onChange={e => setQuantity(e.target.value)} /></label> : <>
          <label>Precio PYG<input type="number" inputMode="numeric" min={0} max={1000000000} step={1} value={price} onChange={e => setPrice(e.target.value)} /></label>
          <label>Estado<select value={active ? 'active' : 'inactive'} onChange={e => setActive(e.target.value === 'active')}><option value="active">Activo</option><option value="inactive">Inactivo</option></select></label>
          <label>Grupo de variantes<input required={!!variant.trim()} maxLength={120} value={variantGroup} onChange={e => setVariantGroup(e.target.value)} /></label>
          <label>Variante<input required={!!variantGroup.trim()} maxLength={120} value={variant} onChange={e => setVariant(e.target.value)} /></label>
          <label>Descripción<textarea rows={2} maxLength={2000} value={description} onChange={e => setDescription(e.target.value)} /></label>
          <label>Condiciones<textarea rows={2} maxLength={1000} value={saleTerms} onChange={e => setSaleTerms(e.target.value)} /></label>
        </>}
      </div>)}
      {review && <>
        <div className="table-wrap"><table><thead><tr><th>SKU</th><th>Producto</th>{own ? <><th>Actual</th><th>Final</th></> : <><th>Precio</th><th>Estado</th></>}<th>Acción</th></tr></thead>
          <tbody>{review.plan.changes.slice(previewPage*20,(previewPage+1)*20).map(c => <tr key={c.sku}><td>{c.sku}</td><td>{c.name}{c.previousName && c.previousName !== c.name && <small>Antes: {c.previousName}</small>}</td>
            {own ? <><td>{c.before ?? '—'}</td><td>{c.after ?? '—'}</td></> : <><td>{formatMerchantPrice(c.catalog.pricePyg)}</td><td>{c.catalog.active ? 'Activo' : 'Inactivo'}</td></>}
            <td>{!c.changed ? 'Sin cambios' : remove ? 'Eliminar' : c.previousName ? 'Actualizar' : 'Crear'}
              {!own && (c.catalog.variantGroup || c.catalog.description || c.catalog.saleTerms) && <HelpTip label={'Detalles de ' + c.sku}>
                {c.catalog.variantGroup && <span>{c.catalog.variantGroup} · {c.catalog.variant}<br /></span>}
                {c.catalog.description && <span>{c.catalog.description}<br /></span>}
                {c.catalog.saleTerms}
              </HelpTip>}</td></tr>)}</tbody></table></div>
        {review.plan.changes.length > 20 && <div className="pagination"><button type="button" disabled={!previewPage} onClick={() => setPreviewPage(p=>p-1)}>Anterior</button>
          <span>{previewPage+1} / {Math.ceil(review.plan.changes.length/20)}</span><button type="button" disabled={(previewPage+1)*20 >= review.plan.changes.length} onClick={() => setPreviewPage(p=>p+1)}>Siguiente</button></div>}
      </>}
      {error && <p className="notice error" role="alert">{error}</p>}
      <div className="heading-actions">
        <button type="submit" className="button button-primary">{busy ? 'Procesando…' : review ? remove ? 'Confirmar eliminación' : 'Confirmar carga' : 'Revisar'}</button>
        {review && <button type="button" className="button button-secondary" onClick={() => {setReview(undefined); setError('');}}>Volver a editar</button>}
        <button type="button" className="button button-secondary" onClick={onClose}>Cancelar</button>
      </div>
    </fieldset>
  </form>;
}
