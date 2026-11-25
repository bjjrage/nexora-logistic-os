import { useEffect, useRef, useState } from 'react';
import { customerData } from '../api';
import { Search } from 'lucide-react';
import { usePortalRead, type CustomerPage } from './customer-data';

import MerchantEditor, { type EditorAction, type MerchantProduct } from './MerchantEditor';

const pageSize = 25;

export default function CustomerProducts({ revision, own = false, refresh }: { revision: number; own?: boolean; refresh: () => void }) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState(''), [action,setAction] = useState<EditorAction>(), [notice,setNotice] = useState('');
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => { if (action) { editor.current?.scrollIntoView({block:'nearest'}); editor.current?.querySelector<HTMLElement>('input:not([readonly]),button[type="submit"]')?.focus({preventScroll:true}); } }, [action]);
  function open(next: EditorAction) { setNotice(''); setAction(next); }
  const query = new URLSearchParams({ q: search.trim(), ...(own ? {own:filter || 'all'} : {active:filter}), limit: String(pageSize), offset: String(page * pageSize) });
  const result = usePortalRead<CustomerPage<MerchantProduct>>('/inventory/products?' + query, revision);

  return <section className="card merchant-catalog" aria-labelledby="customer-catalog-title" aria-busy={result.status === 'loading'}>
    <div className="card-header">
      <h2 id="customer-catalog-title">{own ? 'Depósito propio' : 'Catálogo'}</h2>
      {result.status === 'ready' && <span className="badge badge-neutral">{result.data.total}</span>}
    </div>
    <div className="customer-table-tools">
      <button className="button button-primary" type="button" onClick={() => open({mode:'manual'})}>{own ? 'Carga manual' : 'Nuevo producto'}</button>
      <button className="button button-secondary" type="button" onClick={() => open({mode:'excel'})}>Importar Excel</button>
      {own && <a className="button button-secondary" download href={customerData + '/merchant/stock.xlsx?' + new URLSearchParams({q:search,stock:filter || 'all'})}>Exportar Excel</a>}
      <select aria-label={own ? 'Filtrar existencias propias' : 'Filtrar estado del producto'} value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}>
        <option value="">{own ? 'Todas las cantidades' : 'Todos los estados'}</option>
        {own ? <><option value="positive">Con existencias</option><option value="zero">Sin existencias</option></> : <><option value="1">Activos</option><option value="0">Inactivos</option></>}
      </select>
      <div className="search-field">
        <Search aria-hidden="true" />
        <input aria-label="Buscar productos" placeholder="SKU, producto o código de barras" maxLength={200}
          value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
      </div>
    </div>
    {action && <div ref={editor}><MerchantEditor key={action.mode + (action.product?.id ?? '') + String(action.stock ?? false)} action={action} own={own || !!action.stock}
      onClose={() => setAction(undefined)} onSaved={count => {setAction(undefined); setNotice(count ? 'Cambios guardados · ' + count : 'La carga ya estaba al día.'); setPage(0); refresh();}} /></div>}
    {notice && <p role="status" className="notice">{notice}</p>}
    {result.status === 'loading' && <p className="muted" role="status">Consultando catálogo…</p>}
    {result.status === 'error' && <p className="notice error" role="alert">{result.message}</p>}
    {result.status === 'ready' && <>
      {result.data.items.length ? <div className="table-wrap">
        <table>
          <thead><tr><th>Producto</th><th>{own ? 'Cantidad' : 'Código de barras'}</th><th>Unidad</th><th>Estado</th><th>Acciones</th></tr></thead>
          <tbody>{result.data.items.map(product => <tr key={product.id}>
            <td><strong>{product.name}</strong><small>{product.sku}</small></td>
            <td data-label={own ? "Cantidad" : "Código de barras"}>{own ? product.ownQuantity : product.barcode || '—'}</td>
            <td data-label="Unidad">{product.unit}</td>
            <td><span className={'badge ' + (product.active ? 'badge-success' : 'badge-neutral')}>{product.active ? 'Activo' : 'Inactivo'}</span></td>
            <td><div className="heading-actions"><button className="text-button" disabled={!product.active} onClick={() => open({mode:'manual',product})}>Editar</button>
              {!own && product.active && <button className="text-button" onClick={() => open({mode:'manual',product,stock:true})}>Cargar stock</button>}
              {own && <button className="text-button" onClick={() => open({mode:'remove',product})}>Eliminar</button>}</div></td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="empty-state">{search.trim() || filter ? 'Sin productos para esta búsqueda.' : own ? 'Tu depósito propio está vacío.' : 'Sin productos en el catálogo.'}</p>}
      {(page > 0 || result.data.total > pageSize) && <nav className="pagination" aria-label="Páginas de productos">
        <button type="button" className="button button-secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Anterior</button>
        <span>{page + 1} / {Math.max(1, Math.ceil(result.data.total / pageSize))}</span>
        <button type="button" className="button button-secondary" disabled={(page + 1) * pageSize >= result.data.total} onClick={() => setPage(page + 1)}>Siguiente</button>
      </nav>}
    </>}
  </section>;
}
