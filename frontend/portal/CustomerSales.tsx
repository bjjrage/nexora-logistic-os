import {useState} from 'react';
import {SaleDetails,saleMoney,saleState,type SaleRecord} from '../SaleDetails';
import {usePortalRead} from './customer-data';
import '../sales.css';

export default function CustomerSales({revision}:{revision:number}) {
  const [page,setPage]=useState(0);
  const result=usePortalRead<{items:SaleRecord[];hasMore:boolean}>('/sales?offset='+page*25,revision);
  return <section className="card sales-customer-list">
    <div className="card-header"><h2>Ventas</h2></div>
    {result.status==='loading' && <p role="status">Consultando ventas…</p>}
    {result.status==='error' && <p className="notice error" role="alert">{result.message}</p>}
    {result.status==='ready' && <>
      {result.data.items.length ? result.data.items.map(sale=><details key={sale.id}>
        <summary>{sale.buyerName} · {saleState(sale.state)} · {saleMoney(sale.totalPyg)}</summary>
        <SaleDetails sale={sale} />
      </details>) : <p className="empty-state">Sin ventas.</p>}
      {(page>0 || result.data.hasMore) && <nav className="pagination" aria-label="Páginas de ventas">
        <button className="button button-secondary" disabled={page===0} onClick={()=>setPage(n=>n-1)}>Anterior</button>
        <button className="button button-secondary" disabled={!result.data.hasMore} onClick={()=>setPage(n=>n+1)}>Siguiente</button>
      </nav>}
    </>}
  </section>;
}
