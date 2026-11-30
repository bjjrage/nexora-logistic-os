import { useEffect, useRef, useState } from 'react';
import { api, customerData } from '../api';
import { Search } from 'lucide-react';
import { usePortalRead, type CustomerPage } from './customer-data';

import HelpTip from '../HelpTip';
import MerchantEditor, { formatMerchantPrice, type EditorAction, type MerchantProduct } from './MerchantEditor';

const pageSize = 25;

export default function CustomerProducts({ revision, own = false, commercial = false, refresh }: { revision: number; own?: boolean; commercial?: boolean; refresh: () => void }) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState(''), [action,setAction] = useState<EditorAction>(), [notice,setNotice] = useState('');
  const [link,setLink]=useState<{name:string;url:string}>(), [linkError,setLinkError]=useState(''),[linkBusy,setLinkBusy]=useState(false),[copied,setCopied]=useState(false);
  async function productLink(product:MerchantProduct) {
    setLinkBusy(true);setLinkError('');setLink(undefined);setCopied(false);
    try {
      const {key}=await api<{key:string}>(customerData+'/manu/links',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'logistics-os'},body:JSON.stringify({productId:product.id})});
      setLink({name:[product.name,product.variant].filter(Boolean).join(' · '),url:location.origin+'/portal/#producto='+key});
    } catch(e){setLinkError(e instanceof Error?e.message:'No se pudo generar el enlace.');}
    finally{setLinkBusy(false);}
  }
  const editor = useRef<HTMLDivElement>(null);
  const linkField=useRef<HTMLInputElement>(null);
  useEffect(()=>{if(link)linkField.current?.scrollIntoView({block:'nearest'});},[link]);
  useEffect(() => { if (action) { editor.current?.scrollIntoView({block:'nearest'}); editor.current?.querySelector<HTMLElement>('input:not([readonly]),button[type="submit"]')?.focus({preventScroll:true}); } }, [action]);
  function open(next: EditorAction) { setNotice(''); setAction(next); }
  const query = new URLSearchParams({ q: search.trim(), ...(own ? {own:filter || 'all'} : {active:filter}), limit: String(pageSize), offset: String(page * pageSize) });
  const result = usePortalRead<CustomerPage<MerchantProduct>>('/inventory/products?' + query, revision);
  const groups = new Map<string, MerchantProduct[]>();
  if (result.status === 'ready') {
    for (const product of result.data.items) {
      const key = !own && product.variantGroup ? 'group:' + product.variantGroup.toLowerCase() : product.id;
      const products = groups.get(key);
      if (products) products.push(product);
      else groups.set(key, [product]);
    }
  }

  return <section className="card merchant-catalog" aria-labelledby="customer-catalog-title" aria-busy={result.status === 'loading'}>
    <div className="card-header">
      <div className="help-label"><h2 id="customer-catalog-title">{own ? 'Depósito propio' : 'Catálogo'}</h2>
        {!own && <HelpTip label="Vendible NEXORA">Unidades disponibles de SKU activos en custodia NEXORA. Excluye reservas, cuarentena, tránsito y depósito propio.</HelpTip>}
      </div>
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
    {linkError && <p className="notice error" role="alert">{linkError}</p>}
    {link && <div className="customer-table-tools manu-product-link"><label className="field">Enlace de producto · {link.name}<input ref={linkField} readOnly value={link.url} onFocus={e=>e.target.select()}/></label><button className="button button-secondary" type="button" onClick={async()=>{
      try {await navigator.clipboard.writeText(link.url);setCopied(true);}
      catch {
        linkField.current?.focus();
        linkField.current?.select();
        if(document.execCommand('copy')) setCopied(true);
        else setLinkError('El enlace está seleccionado. Usá la opción Copiar de tu navegador.');
      }
    }}>{copied?'Copiado':'Copiar enlace'}</button><a className="button button-secondary" href={link.url} target="_blank" rel="noreferrer">Abrir enlace</a></div>}
    {notice && <p role="status" className="notice">{notice}</p>}
    {result.status === 'loading' && <p className="muted" role="status">Consultando catálogo…</p>}
    {result.status === 'error' && <p className="notice error" role="alert">{result.message}</p>}
    {result.status === 'ready' && <>
      {result.data.items.length ? <div className="table-wrap">
        <table>
          <thead><tr><th>Producto</th><th>{own ? 'Cantidad' : 'Precio'}</th><th>{own ? 'Unidad' : 'Vendible NEXORA'}</th><th>Estado</th><th>Acciones</th></tr></thead>
          {Array.from(groups, ([key, products]) => {
            const first = products[0];
            const group = !own && first.variantGroup;
            const sharedName = products.length > 1 && products.every(product => product.name === first.name);
            return <tbody key={key}>
              {group && <tr className="merchant-variant-heading"><th scope="rowgroup" colSpan={5}>{sharedName ? first.name : group}</th></tr>}
              {products.map(product => <tr key={product.id}>
                <td><strong>{group ? product.variant ?? product.name : product.name}</strong>
                  <small>{product.sku}{!own && product.barcode && product.barcode !== product.sku ? ' · ' + product.barcode : ''}</small></td>
                <td data-label={own ? 'Cantidad' : 'Precio'}>{own ? product.ownQuantity : formatMerchantPrice(product.pricePyg)}</td>
                <td data-label={own ? 'Unidad' : 'Vendible NEXORA'}>{own ? product.unit : product.nexoraSellable ?? '—'}</td>
                <td><span className={'badge ' + (product.active ? 'badge-success' : 'badge-neutral')}>{product.active ? 'Activo' : 'Inactivo'}</span></td>
                <td><div className="heading-actions"><button className="text-button" disabled={own && !product.active} onClick={() => open({mode:'manual',product})}>Editar</button>
                  {!own && product.active && <button className="text-button" onClick={() => open({mode:'manual',product,stock:true})}>Cargar stock</button>}
                  {!own && commercial && product.active && <button className="text-button" disabled={linkBusy} onClick={()=>void productLink(product)}>Crear enlace</button>}
                  {own && <button className="text-button" onClick={() => open({mode:'remove',product})}>Eliminar</button>}</div></td>
              </tr>)}
            </tbody>;
          })}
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
