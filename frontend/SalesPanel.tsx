import {useEffect,useRef,useState,type FormEvent} from 'react';
import {api} from './api';
import HelpTip from './HelpTip';
import {SaleDetails,saleMoney,saleState,type SaleRecord} from './SaleDetails';
import './sales.css';

type Client = {id:string;name:string;archivedAt?:string|null};
type Page = {items:SaleRecord[];hasMore:boolean};
type Action = 'confirm'|'payment/verify'|'cancel';
const fields = (event:FormEvent<HTMLFormElement>) => new FormData(event.currentTarget);
const value = (form:FormData,key:string) => String(form.get(key)??'').trim();

export default function SalesPanel({clients,openOrder}:{clients:Client[];openOrder:(id:string,clientId:string,reference:string)=>void}) {
  const [page,setPage]=useState(0), [data,setData]=useState<Page>(), [refresh,setRefresh]=useState(0);
  const [selected,setSelected]=useState<SaleRecord>(), [creating,setCreating]=useState(false);
  const [action,setAction]=useState<Action>(), [busy,setBusy]=useState(false), [error,setError]=useState('');
  const [lines,setLines]=useState(()=>[crypto.randomUUID()]);
  const reference=useRef(''), retry=useRef<{fingerprint:string;id:string}|undefined>(undefined);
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
      setSelected(sale); setCreating(false); setAction(undefined); setPage(0); setRefresh(n=>n+1);
    } catch(error) {setError(error instanceof Error ? error.message : 'No se pudo guardar la venta.');}
    finally {setBusy(false);}
  }

  async function submitQuote(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=fields(event);
    await command('quotes',{origin:'MANUAL',sourceRef:reference.current,clientId:value(form,'clientId'),
      buyerName:value(form,'buyerName'),buyerPhone:value(form,'buyerPhone'),destination:value(form,'destination'),
      coverageZone:value(form,'coverageZone'),coverageConfirmed:form.has('coverageConfirmed'),
      deliveryDate:value(form,'deliveryDate'),windowStart:value(form,'windowStart')||undefined,windowEnd:value(form,'windowEnd')||undefined,
      freightPyg:Number(value(form,'freightPyg')),reservationMinutes:Number(value(form,'reservationMinutes')),
      lines:form.getAll('sku').map((sku,index)=>({sku,quantity:Number(form.getAll('quantity')[index])}))});
  }

  async function submitAction(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!selected || !action) return;
    const form=fields(event);
    const payload=action==='confirm' ? {accepted:form.has('accepted'),confirmationRef:value(form,'confirmationRef'),totalPyg:selected.totalPyg}
      : action==='payment/verify' ? {reference:value(form,'reference'),source:value(form,'source'),amountPyg:Number(value(form,'amountPyg'))}
      : {reason:value(form,'reason')};
    await command(selected.id+'/'+action,payload);
  }

  async function select(id:string) {
    setBusy(true);setError('');
    try {setSelected(await api<SaleRecord>('/api/sales/'+id));setCreating(false);setAction(undefined);}
    catch(error){setError(error instanceof Error?error.message:'No se pudo consultar la venta.');}
    finally{setBusy(false);}
  }

  return <section className="sales-workspace">
    <div className="heading-actions">
      <button type="button" className="button button-primary" disabled={busy} onClick={()=>{
        reference.current=crypto.randomUUID();setLines([crypto.randomUUID()]);setCreating(true);setSelected(undefined);setAction(undefined);setError('');
      }}>Nueva cotización</button>
      <button type="button" className="button button-secondary" disabled={busy} onClick={()=>{
        setRefresh(n=>n+1);if(selected) void select(selected.id);
      }}>Actualizar</button>
    </div>
    {error && <p className="notice error" role="alert">{error}</p>}
    {creating && <form className="card sales-card" onSubmit={submitQuote}>
      <div className="card-header"><h2>Cotización</h2></div>
      <fieldset disabled={busy}>
        <div className="sales-fields">
          <label>Comercio<select name="clientId" required defaultValue=""><option value="" disabled>Elegí un comercio</option>{clients.filter(c=>!c.archivedAt).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label>Comprador<input name="buyerName" maxLength={500} required /></label>
          <label>Teléfono<input name="buyerPhone" type="tel" maxLength={80} required /></label>
          <label>Dirección<input name="destination" maxLength={500} required /></label>
          <label>Zona de entrega<input name="coverageZone" maxLength={160} required /></label>
          <label>Fecha de entrega<input name="deliveryDate" type="date" required /></label>
          <label>Desde<input name="windowStart" type="time" /></label>
          <label>Hasta<input name="windowEnd" type="time" /></label>
          <label>Flete (PYG)<input name="freightPyg" type="number" min={0} max={1000000000} step={1} required /></label>
          <label>Reserva (minutos)<input name="reservationMinutes" type="number" min={1} max={2147483647} step={1} required /></label>
        </div>
        <label className="sales-check"><input type="checkbox" name="coverageConfirmed" required />Cobertura, capacidad y flete verificados por Operaciones</label>
        {lines.map((id,index)=><div className="sales-line" key={id}>
          <label>SKU {index+1}<input name="sku" maxLength={100} required /></label>
          <label>Cantidad {index+1}<input name="quantity" type="number" min={1} max={200} step={1} required /></label>
          {lines.length>1&&<button type="button" className="text-button" onClick={()=>setLines(rows=>rows.filter(item=>item!==id))}>Quitar</button>}
        </div>)}
        <div className="heading-actions">
          <button type="button" className="button button-secondary" disabled={lines.length>=200} onClick={()=>setLines(rows=>[...rows,crypto.randomUUID()])}>Agregar SKU</button>
          <button className="button button-primary" type="submit">Guardar cotización</button>
          <button className="text-button" type="button" onClick={()=>setCreating(false)}>Cerrar</button>
        </div>
      </fieldset>
    </form>}
    {selected && <section className="card sales-card" aria-labelledby="sale-detail">
      <div className="card-header"><h2 id="sale-detail">Detalle de venta</h2><span className="badge badge-neutral">{saleState(selected.state)}</span></div>
      <SaleDetails sale={selected} staff />
      <div className="heading-actions">
        {selected.state==='QUOTED' && <button type="button" className="button button-primary" disabled={busy} onClick={()=>setAction('confirm')}>Confirmar y reservar</button>}
        {selected.state==='AWAITING_PAYMENT' && <button type="button" className="button button-primary" disabled={busy} onClick={()=>setAction('payment/verify')}>Verificar pago</button>}
        {selected.state==='CONFIRMED' && selected.orderId && <button type="button" className="button button-primary" disabled={busy}
          onClick={()=>openOrder(selected.orderId!,selected.clientId,'VENTA-'+selected.id)}>Ver pedido operativo</button>}
        {['QUOTED','AWAITING_PAYMENT','CONFIRMED'].includes(selected.state)
          && <button type="button" className="button button-secondary" disabled={busy} onClick={()=>setAction('cancel')}>Cancelar venta</button>}
        <button type="button" className="text-button" disabled={busy} onClick={()=>{setSelected(undefined);setAction(undefined);}}>Cerrar detalle</button>
      </div>
      {action && <form className="sales-action" key={action} onSubmit={submitAction}>
        <fieldset disabled={busy}>
          <div className="sales-fields">
            {action==='confirm' && <label>Referencia de aceptación<input name="confirmationRef" maxLength={500} required /></label>}
            {action==='payment/verify' && <>
              <label>Fuente de acreditación<input name="source" maxLength={160} required /></label>
              <label>Referencia bancaria<input name="reference" maxLength={160} required /></label>
              <label>Importe acreditado (PYG)<input name="amountPyg" type="number" min={1} step={1} required /></label>
            </>}
            {action==='cancel' && <label>Motivo de cancelación<input name="reason" maxLength={500} required /></label>}
          </div>
          {action==='confirm' && <label className="sales-check"><input type="checkbox" name="accepted" required />El comprador aceptó la cotización por {saleMoney(selected.totalPyg)}</label>}
          {action==='payment/verify' && <label className="sales-check"><input type="checkbox" required />Verifiqué la acreditación en la fuente indicada</label>}
          <button className="button button-primary" type="submit">{action==='confirm'?'Reservar stock':action==='cancel'?'Confirmar cancelación':'Registrar pago verificado'}</button>
        </fieldset>
      </form>}
    </section>}
    <section className="card sales-card">
      <div className="card-header"><div className="help-label"><h2>Ventas registradas</h2><HelpTip label="Estados de venta">Una reserva pendiente de pago permanece fuera del despacho. El vencimiento se configura en cada cotización.</HelpTip></div></div>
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
