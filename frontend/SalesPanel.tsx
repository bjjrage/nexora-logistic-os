import {useEffect,useRef,useState,type FormEvent} from 'react';
import {api} from './api';
import HelpTip from './HelpTip';
import {SaleDetails,saleMoney,saleState,type SaleRecord} from './SaleDetails';
import './sales.css';

type Page = {items:SaleRecord[];hasMore:boolean};
const fields = (event:FormEvent<HTMLFormElement>) => new FormData(event.currentTarget);
const value = (form:FormData,key:string) => String(form.get(key)??'').trim();

export default function SalesPanel({openOrder}:{openOrder:(id:string,clientId:string,reference:string)=>void}) {
  const [page,setPage]=useState(0), [data,setData]=useState<Page>(), [refresh,setRefresh]=useState(0);
  const [selected,setSelected]=useState<SaleRecord>();
  const [action,setAction]=useState(false), [busy,setBusy]=useState(false), [error,setError]=useState('');
  const retry=useRef<{fingerprint:string;id:string}|undefined>(undefined);
  useEffect(()=>{
    const controller=new AbortController();
    void api<Page>('/api/sales?offset='+page*25,{signal:controller.signal})
      .then(result=>{if(!controller.signal.aborted) setData(result);})
      .catch(error=>{if(!controller.signal.aborted) setError(error.message);});
    return ()=>controller.abort();
  },[page,refresh]);

  async function command(endpoint:string,payload:Record<string,unknown>) {
    const fingerprint=JSON.stringify([endpoint,payload]);
    if(retry.current?.fingerprint!==fingerprint) retry.current={fingerprint,id:crypto.randomUUID()};
    setBusy(true); setError('');
    try {
      const sale=await api<SaleRecord>('/api/sales/'+endpoint,{method:'POST',
        headers:{'Content-Type':'application/json','X-Requested-With':'logistics-os'},
        body:JSON.stringify({...payload,commandId:retry.current.id})});
      setSelected(sale); setAction(false); setPage(0); setRefresh(n=>n+1);
    } catch(error) {setError(error instanceof Error ? error.message : 'No se pudo guardar la venta.');}
    finally {setBusy(false);}
  }

  async function submitAction(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!selected || !action) return;
    const form=fields(event);
    await command(selected.id+'/cancel',{reason:value(form,'reason')});
  }

  async function select(id:string) {
    setBusy(true);setError('');
    try {setSelected(await api<SaleRecord>('/api/sales/'+id));setAction(false);}
    catch(error){setError(error instanceof Error?error.message:'No se pudo consultar la venta.');}
    finally{setBusy(false);}
  }

  return <section className="sales-workspace">
    <div className="heading-actions">
      <button type="button" className="button button-secondary" disabled={busy} onClick={()=>{
        setRefresh(n=>n+1);if(selected) void select(selected.id);
      }}>Actualizar</button>
    </div>
    {error && <p className="notice error" role="alert">{error}</p>}
    {selected && <section className="card sales-card" aria-labelledby="sale-detail">
      <div className="card-header"><h2 id="sale-detail">Detalle de venta</h2><span className="badge badge-neutral">{saleState(selected.state)}</span></div>
      <SaleDetails sale={selected} staff />
      <div className="heading-actions">
        {selected.state==='CONFIRMED' && selected.paymentState==='VERIFIED' && selected.orderId && <button type="button" className="button button-primary" disabled={busy}
          onClick={()=>openOrder(selected.orderId!,selected.clientId,'VENTA-'+selected.id)}>Ver pedido operativo</button>}
        {['QUOTED','AWAITING_PAYMENT','CONFIRMED'].includes(selected.state)
          && <button type="button" className="button button-secondary" disabled={busy} onClick={()=>setAction(true)}>Cancelar venta</button>}
        <button type="button" className="text-button" disabled={busy} onClick={()=>{setSelected(undefined);setAction(false);}}>Cerrar detalle</button>
      </div>
      {action && <form className="sales-action" onSubmit={submitAction}>
        <fieldset disabled={busy}>
          <div className="sales-fields">
            <label>Motivo de cancelación<input name="reason" maxLength={500} required /></label>
          </div>
          <button className="button button-primary" type="submit">Confirmar cancelación</button>
        </fieldset>
      </form>}
    </section>}
    <section className="card sales-card">
      <div className="card-header"><div className="help-label"><h2>Ventas registradas</h2><HelpTip label="Estados de venta">Una reserva pendiente de pago permanece fuera del despacho. El vencimiento sigue la política del comercio.</HelpTip></div></div>
      {!data ? <p role="status">Consultando ventas…</p> : data.items.length ? <div className="table-wrap">
        <table><thead><tr><th>Comprador</th><th>Estado</th><th>Pago</th><th>Total</th><th>Acción</th></tr></thead><tbody>
          {data.items.map(sale=><tr key={sale.id}><td>{sale.buyerName}<small>{sale.clientName}</small></td><td>{saleState(sale.state)}</td>
            <td>{saleState(sale.paymentState)}</td><td>{saleMoney(sale.totalPyg)}</td>
            <td><button className="text-button" type="button" disabled={busy} onClick={()=>void select(sale.id)}>Ver venta</button></td></tr>)}
        </tbody></table>
      </div> : <p className="empty-state">Sin ventas.</p>}
      {data && (page>0 || data.hasMore) && <nav className="pagination" aria-label="Páginas de ventas">
        <button className="button button-secondary" disabled={page===0} onClick={()=>setPage(n=>n-1)}>Anterior</button>
        <button className="button button-secondary" disabled={!data.hasMore} onClick={()=>setPage(n=>n+1)}>Siguiente</button>
      </nav>}
    </section>
  </section>;
}
