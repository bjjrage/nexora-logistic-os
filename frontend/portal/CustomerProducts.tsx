import { useState } from 'react';
import { Search } from 'lucide-react';
import { usePortalRead, type CustomerPage } from './customer-data';

type Product = { id: string; sku: string; name: string; barcode?: string | null; unit: string; active: boolean };

const pageSize = 25;

export default function CustomerProducts({ revision }: { revision: number }) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const query = new URLSearchParams({ q: search.trim(), limit: String(pageSize), offset: String(page * pageSize) });
  const result = usePortalRead<CustomerPage<Product>>('/inventory/products?' + query, revision);

  return <section className="card" aria-labelledby="customer-catalog-title" aria-busy={result.status === 'loading'}>
    <div className="card-header">
      <h2 id="customer-catalog-title">Catálogo</h2>
      {result.status === 'ready' && <span className="badge badge-neutral">{result.data.total}</span>}
    </div>
    <div className="customer-table-tools">
      <div className="search-field">
        <Search aria-hidden="true" />
        <input aria-label="Buscar productos" placeholder="SKU, producto o código de barras" maxLength={200}
          value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
      </div>
    </div>
    {result.status === 'loading' && <p className="muted" role="status">Consultando catálogo…</p>}
    {result.status === 'error' && <p className="notice error" role="alert">{result.message}</p>}
    {result.status === 'ready' && <>
      {result.data.items.length ? <div className="table-wrap">
        <table>
          <thead><tr><th>Producto</th><th>Código de barras</th><th>Unidad</th><th>Estado</th></tr></thead>
          <tbody>{result.data.items.map(product => <tr key={product.id}>
            <td><strong>{product.name}</strong><small>{product.sku}</small></td>
            <td>{product.barcode || '—'}</td>
            <td>{product.unit}</td>
            <td><span className={'badge ' + (product.active ? 'badge-success' : 'badge-neutral')}>{product.active ? 'Activo' : 'Inactivo'}</span></td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="empty-state">{search.trim() ? 'Sin productos para esta búsqueda.' : 'Sin productos en el catálogo.'}</p>}
      {(page > 0 || result.data.total > pageSize) && <nav className="pagination" aria-label="Páginas de productos">
        <button type="button" className="button button-secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Anterior</button>
        <span>{page + 1} / {Math.max(1, Math.ceil(result.data.total / pageSize))}</span>
        <button type="button" className="button button-secondary" disabled={(page + 1) * pageSize >= result.data.total} onClick={() => setPage(page + 1)}>Siguiente</button>
      </nav>}
    </>}
  </section>;
}
