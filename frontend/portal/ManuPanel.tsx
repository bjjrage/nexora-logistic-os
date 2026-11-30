import { useState, type FormEvent } from 'react';
import { api, customerData } from '../api';
import { usePortalRead } from './customer-data';

type Settings={name:string;business:string;tone:string;instructions:string;active:number;monthly_cents:number;revision:number};
type Dashboard={settings:Settings;catalog:{products:number;units:number;version:number|null};month:string;usage:{inputs:number|null;outputs:number|null;charged:number|null;pending:number|null};checkout:boolean;coverageConfigured:boolean;providerConfigured:boolean};
type Thread={id:string;human:number;updated_at:string;product_sku:string|null;quote_id:string|null};
type Detail={human:number;messages:Message[];sku:string|null;sale:{id:string;orderId:string|null;totalPyg:number;state:string}|null;draft:{quantity?:number;buyerName?:string;buyerPhone?:string;address?:string;deliveryDate?:string}};
type Message={role:string;content:string;created_at:string};

function displayMessage(message:Message) {
  try {
    const data=JSON.parse(message.content);
    if(data.type==='quote' && data.sale) return 'Cotización · '+data.sale.totalPyg+' PYG · Flete '+data.sale.freightPyg+' PYG';
    if(data.type==='order' && data.sale) return 'Pedido '+data.sale.orderId+' · '+data.sale.totalPyg+' PYG';
    if(data.type==='quote' && data.sku) return data.quantity+' × '+data.sku+' · '+data.address;
    if(data.type==='confirm' && data.accepted) return 'Compra confirmada · '+data.totalPyg+' PYG';
  } catch { /* Plain conversational text. */ }
  return message.content;
}
export default function ManuPanel({page}:{page:'conversaciones'|'mi-bot'|'configuracion'}) {
  const [revision,refresh]=useState(0),[id,select]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const inbox=page==='conversaciones';
  const dashboard=usePortalRead<Dashboard>(inbox?null:'/manu/settings',revision);
  const threads=usePortalRead<Thread[]>(inbox?'/manu/threads':null,revision);
  const detail=usePortalRead<Detail>(inbox&&id?'/manu/threads/'+id:null,revision);
  const ready=dashboard.status==='ready'?dashboard.data:null;
  const limitNanos=(ready?.settings.monthly_cents??0)*10_000_000;
  const exhausted=Boolean(ready && limitNanos<=Number(ready.usage.charged??0)+Number(ready.usage.pending??0));
  async function save(path:string,data:unknown) {
    setBusy(true);setError('');
    try {
      await api(customerData+'/manu/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'logistics-os'},body:JSON.stringify(data)});
      refresh(v=>v+1);
    } catch(e) { setError(e instanceof Error?e.message:'Error al guardar.'); }
    finally {setBusy(false);}
  }
  function configure(e:FormEvent<HTMLFormElement>,s:Settings) {
    e.preventDefault();
    const fields=new FormData(e.currentTarget);
    void save('settings',{revision:s.revision,name:String(fields.get('name')??s.name).trim()||'MANU',business:fields.get('business')??s.business,
      tone:fields.get('tone')??s.tone,instructions:'',
      monthlyCents:fields.has('limit')?Math.round(Number(fields.get('limit'))*100):s.monthly_cents,
      active:page==='mi-bot'?fields.has('active'):Boolean(s.active)});
  }
  return <section className="card">
    <div className="card-header"><h2>{inbox?'Bandeja':page==='mi-bot'?'Asistente':'Comercio'}</h2>
      <button className="button button-secondary" onClick={()=>refresh(v=>v+1)}>Actualizar</button></div>
    {[error,...[dashboard,threads,detail].map(r=>r.status==='error'?r.message:'')].filter(Boolean).map((m,i)=><p className="notice error" role="alert" key={i}>{m}</p>)}
    {(dashboard.status==='loading'||threads.status==='loading'||detail.status==='loading')&&<p role="status">Cargando…</p>}
    {threads.status==='ready' && <><label>Conversación<select value={id} onChange={e=>select(e.target.value)}>
      <option value="">{threads.data.length?'Seleccionar':'Sin conversaciones'}</option>
      {threads.data.map(t=><option key={t.id} value={t.id}>{t.product_sku??'Consulta'} · {new Date(t.updated_at).toLocaleString('es-PY',{dateStyle:'short',timeStyle:'short'})} · {t.human?'Humana':t.quote_id?'Venta':'MANU'}</option>)}</select></label></>}
    {detail.status==='ready' && <>
      <dl><dt>Producto</dt><dd>{detail.data.sku??'—'}</dd><dt>Comprador</dt><dd>{detail.data.draft.buyerName||'—'}</dd>
        <dt>Recorrido</dt><dd>{detail.data.sale?.state??'Consulta'}</dd>
        {detail.data.sale&&<><dt>Venta</dt><dd>{detail.data.sale.id} · {detail.data.sale.totalPyg} PYG</dd>{detail.data.sale.orderId&&<><dt>Pedido</dt><dd>{detail.data.sale.orderId}</dd></>}</>}
      </dl><ul className="customer-summary-list">{detail.data.messages.map((m,i)=><li key={i} className="customer-summary-row">
      <strong>{m.role==='user'?'Comprador':m.role==='human'?'Operador':'MANU'}</strong><span>{displayMessage(m)}</span></li>)}</ul>
      <button className="button button-secondary" disabled={busy} onClick={()=>void save('threads/'+id,{type:'control',human:!detail.data.human})}>{detail.data.human?'Devolver a MANU':'Tomar conversación'}</button>
      {Boolean(detail.data.human)&&<form onSubmit={e=>{e.preventDefault();void save('threads/'+id,{type:'reply',id:crypto.randomUUID(),message:new FormData(e.currentTarget).get('message')});}}>
        <label>Respuesta<textarea name="message" required maxLength={2000}/></label><button disabled={busy} className="button button-primary">Enviar</button></form>}</>}
    {dashboard.status==='ready' && <form key={dashboard.data.settings.revision} onSubmit={e=>configure(e,dashboard.data.settings)}>
      {page==='mi-bot'?<>
        <label>Nombre del asistente<input maxLength={80} name="name" defaultValue={dashboard.data.settings.name}/></label>
        <label>Tono<input maxLength={120} name="tone" defaultValue={dashboard.data.settings.tone}/></label>
        <dl><dt>MANU</dt><dd>{!dashboard.data.settings.active?'Pausado':!dashboard.data.providerConfigured?'Proveedor pendiente':exhausted?'Presupuesto agotado':'Activado'}</dd>
          <dt>Catálogo</dt><dd>{dashboard.data.catalog.version? 'Sincronizado · v'+dashboard.data.catalog.version:'Sin cambios publicados'}</dd>
          <dt>Productos activos</dt><dd>{dashboard.data.catalog.products}</dd><dt>Vendible NEXORA</dt><dd>{dashboard.data.catalog.units} unidades</dd>
          <dt>Conexión al OS</dt><dd>{dashboard.data.checkout?'Checkout habilitado':'Checkout pendiente de NEXORA'}</dd>
          <dt>Cobertura</dt><dd>{dashboard.data.coverageConfigured?'Configurada':'Pendiente de NEXORA'}</dd>
          <dt>Proveedor</dt><dd>{!dashboard.data.providerConfigured?'Pendiente de NEXORA':dashboard.data.usage.inputs?'Uso registrado':'Configurado · sin uso este mes'}</dd>
          <dt>Consumo del mes</dt><dd>{(Number(dashboard.data.usage.inputs??0)+Number(dashboard.data.usage.outputs??0)).toLocaleString('es-PY')} tokens · USD {Number(dashboard.data.usage.charged??0)/1e9}</dd></dl>
        <label><input type="checkbox" name="active" defaultChecked={Boolean(dashboard.data.settings.active)}/> Activar MANU</label>
      </>:<>
        <label>Información del negocio<textarea maxLength={1200} name="business" defaultValue={dashboard.data.settings.business}/></label>
        <label>Límite mensual (USD)<input type="number" name="limit" min="0" max="1000" step="0.01" required defaultValue={dashboard.data.settings.monthly_cents/100}/></label>
        <dl><dt>Consumo · {dashboard.data.month}</dt><dd>{dashboard.data.usage.inputs??0} tokens de entrada · {dashboard.data.usage.outputs??0} de salida</dd>
          <dt>Costo estimado</dt><dd>USD {Number(dashboard.data.usage.charged??0)/1e9}</dd>
          <dt>Reservas pendientes</dt><dd>USD {Number(dashboard.data.usage.pending??0)/1e9}</dd></dl>
      </>}
      <button className="button button-primary" disabled={busy}>Guardar</button>
    </form>}
  </section>;
}
