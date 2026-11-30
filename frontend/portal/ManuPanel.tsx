import {useEffect, useRef, useState, type FormEvent, type ReactNode} from 'react';
import { ArrowRight, Bot, PackageCheck, Pause, Play, RefreshCw, Settings2 } from 'lucide-react';
import {api, customerData} from '../api';
import HelpTip from '../HelpTip';
import StatCard from '../StatCard';
import ManuMessageText from './ManuMessageText';
import {saleMoney, saleState} from '../SaleDetails';
import {usePortalRead} from './customer-data';
import './manu-panel.css';

type Settings={name:string;business:string;tone:string;instructions:string;active:number;monthly_cents:number;revision:number};
type Dashboard={
  settings:Settings;catalog:{products:number;units:number;version:number|null};
  usage:{inputs:number|null;outputs:number|null;charged:number|null;pending:number|null};
  checkout:boolean;coverageConfigured:boolean;syntheticCoverage?:boolean;providerConfigured:boolean;
};
type Thread={id:string;human:number;updated_at:string;productName:string|null;buyerName:string|null;product_sku:string|null;quote_id:string|null};
type Message={role:string;content:string;created_at:string};
type Detail={
  human:number;messages:Message[];sku:string|null;
  sale:{id:string;orderId:string|null;totalPyg:number;state:string}|null;
  draft:{quantity?:number;buyerName?:string;buyerPhone?:string;address?:string;deliveryDate?:string};
};
type Save=(path:string,data:unknown)=>Promise<boolean>;
const quantity=new Intl.NumberFormat('es-PY');
const dollars=new Intl.NumberFormat('es-PY',{style:'currency',currency:'USD',maximumFractionDigits:9});
const dateTime=new Intl.DateTimeFormat('es-PY',{dateStyle:'short',timeStyle:'short',timeZone:'America/Asuncion'});
const saveSettings=(save:Save,s:Settings,changes:object)=>save('settings',{
  revision:s.revision,name:s.name,tone:s.tone,business:s.business,instructions:s.instructions,
  active:Boolean(s.active),monthlyCents:s.monthly_cents,...changes,
});
const money=(nanos:number|null)=>dollars.format(Number(nanos??0)/1e9);

function displayMessage(message:Message) {
  try {
    const data=JSON.parse(message.content);
    if(data.type==='quote' && data.sale) return 'Cotización · '+saleMoney(data.sale.totalPyg)+' · Flete '+saleMoney(data.sale.freightPyg);
    if(data.type==='order' && data.sale) return 'Pedido generado · '+saleMoney(data.sale.totalPyg);
    if(data.type==='quote' && data.sku) return data.quantity+' × '+data.sku+' · '+data.address;
    if(data.type==='confirm' && data.accepted) return 'Compra confirmada · '+saleMoney(data.totalPyg);
  } catch { /* Plain conversational text. */ }
  return message.content;
}

function Status({ok,children}:{ok?:boolean;children:ReactNode}) {
  return <span className={'badge '+(ok?'badge-success':'badge-neutral')}>{children}</span>;
}

function Console({data,save,busy}:{data:Dashboard;save:Save;busy:boolean}) {
  const {settings,catalog,usage}=data;
  const active=Boolean(settings.active);
  const exhausted=settings.monthly_cents*10_000_000<=Number(usage.charged??0)+Number(usage.pending??0);
  const assistance=active?(data.providerConfigured?(exhausted?'Presupuesto agotado':'Activa'):'Proveedor pendiente'):'Pausada';
  const canSell=data.checkout&&data.coverageConfigured&&catalog.units>0;
  const saleStatus=canSell?'Habilitada':!data.checkout||!data.coverageConfigured?'Configuración pendiente':'Sin stock vendible';
  const requirements=[
    {label:'Catálogo',value:catalog.products?'Sincronizado':'Sin productos activos',ok:catalog.products>0,help:'Gestioná las fichas desde Productos. Los cambios se reflejan automáticamente.'},
    {label:'OS',value:data.checkout?'Checkout habilitado':'Pendiente de NEXORA',ok:data.checkout,help:'NEXORA habilita la integración de venta y reserva por comercio.'},
    {label:'Cobertura',value:data.syntheticCoverage?'Sintética · QA':data.coverageConfigured?'Configurada':'Pendiente de NEXORA',ok:data.coverageConfigured,help:data.syntheticCoverage?'QA usa geometrías y fletes sintéticos. Cada cotización verifica la dirección con Nominatim.':'NEXORA configura las zonas y los fletes. La cobertura se verifica al cotizar.'},
    {label:'Presupuesto',value:exhausted?'Agotado':'Disponible',ok:!exhausted,help:'Consultá el consumo y ajustá el límite mensual desde Configuración.'},
    {label:'Proveedor IA',value:data.providerConfigured?(usage.inputs?'Uso registrado':'Configurado · sin uso'):'Pendiente de NEXORA',ok:Boolean(data.providerConfigured&&usage.inputs),help:'El estado muestra configuración y uso del mes. NEXORA gestiona el acceso al proveedor.'},
    {label:'Canales Meta',value:'Pendiente · NX-05',ok:false,help:'WhatsApp e Instagram requieren habilitación en NX-05.'},
  ];
  return <>
    <div className="page-heading manu-console-heading">
      <div className="help-label"><h1>MANU Comercial</h1><HelpTip label="Pausar MANU">La pausa detiene la asistencia de MANU. La venta por formulario sigue disponible.</HelpTip></div>
      <div className="manu-console-actions"><Status ok={assistance==='Activa'}>Asistencia · {assistance}</Status>
      <button type="button" className={'button '+(active?'button-secondary':'button-primary')} disabled={busy}
        onClick={()=>void saveSettings(save,settings,{active:!active})}>{active?<Pause aria-hidden="true"/>:<Play aria-hidden="true"/>}{active?'Pausar MANU':'Activar MANU'}</button></div>
    </div>
    <section className="stat-grid manu-metrics" aria-label="Indicadores de MANU">
      <StatCard label="Productos activos" value={quantity.format(catalog.products)} caption="Ver catálogo" onClick={()=>{location.hash='productos';}}/>
      <StatCard label="Vendible NEXORA" value={quantity.format(catalog.units)} caption="Unidades · Ver inventario" onClick={()=>{location.hash='inventario';}}/>
      <StatCard label="IA · Consumo mensual" value={quantity.format(Number(usage.inputs??0)+Number(usage.outputs??0))} caption={'Tokens · '+money(usage.charged)+' estimados'} onClick={()=>{location.hash='configuracion';}}/>
    </section>
    <div className="manu-modes">
      <section className="manu-surface manu-mode">
        <div className="manu-mode-heading"><PackageCheck aria-hidden="true"/><h2>Venta automática</h2><Status ok={canSell}>{saleStatus}</Status></div>
        <div className="manu-mode-footer"><span>Formulario · Sin IA</span><a href="#productos" className="text-button">Ir a Productos <ArrowRight aria-hidden="true"/></a></div>
      </section>
      <section className="manu-surface manu-mode">
        <div className="manu-mode-heading"><Bot aria-hidden="true"/><h2>Asistencia MANU</h2><Status ok={assistance==='Activa'}>{assistance}</Status></div>
        <div className="manu-mode-footer"><span>Consultas · Bajo demanda</span><a href="#conversaciones" className="text-button">Ir a Conversaciones <ArrowRight aria-hidden="true"/></a></div>
      </section>
    </div>
    <section className="manu-surface manu-integrations" aria-labelledby="manu-integrations-title">
      <h2 id="manu-integrations-title">Integraciones y requisitos</h2>
      <ul>{requirements.map(item=><li key={item.label}>
        <div className="help-label"><strong>{item.label}</strong><HelpTip label={item.label}>{item.help}</HelpTip></div>
        <Status ok={item.ok}>{item.value}</Status>
      </li>)}</ul>
    </section>
    <details className="manu-personalize">
      <summary><Settings2 aria-hidden="true"/> Personalizar asistente</summary>
      <form className="manu-form" key={settings.revision} onSubmit={e=>{
        e.preventDefault();
        const f=new FormData(e.currentTarget);
        void saveSettings(save,settings,{name:String(f.get('name')).trim()||'MANU',tone:f.get('tone')});
      }}>
        <label className="field">Nombre del asistente<input name="name" maxLength={80} defaultValue={settings.name}/></label>
        <label className="field">Tono<input name="tone" maxLength={120} defaultValue={settings.tone}/></label>
        <button className="button button-primary" disabled={busy}>Guardar</button>
      </form>
    </details>
  </>;
}

function Configuration({data,save,busy}:{data:Dashboard;save:Save;busy:boolean}) {
  const {settings,usage}=data;
  return <div className="manu-config">
    <section className="manu-surface"><h2>Negocio</h2>
      <form className="manu-form" key={settings.revision} onSubmit={e=>{
        e.preventDefault();
        void saveSettings(save,settings,{business:new FormData(e.currentTarget).get('business')});
      }}>
        <label className="field">Información del negocio<textarea name="business" rows={4} maxLength={1200} defaultValue={settings.business}/></label>
        <button className="button button-primary" disabled={busy}>Guardar negocio</button>
      </form>
    </section>
    <section className="manu-surface"><h2>Consumo de IA</h2>
      <ul className="manu-facts">
        <li><span>Entrada</span><strong>{quantity.format(Number(usage.inputs??0))} tokens</strong></li>
        <li><span>Salida</span><strong>{quantity.format(Number(usage.outputs??0))} tokens</strong></li>
        <li><span>Costo estimado</span><strong>{money(usage.charged)}</strong></li>
        <li><span>Consumo por conciliar</span><strong>{money(usage.pending)}</strong></li>
      </ul>
      <form className="manu-form" key={settings.revision} onSubmit={e=>{
        e.preventDefault();
        void saveSettings(save,settings,{monthlyCents:Math.round(Number(new FormData(e.currentTarget).get('limit'))*100)});
      }}>
        <label className="field">Límite mensual (USD)<input type="number" name="limit" min="0" max="1000" step="0.01" required defaultValue={settings.monthly_cents/100}/></label>
        <button className="button button-primary" disabled={busy}>Guardar límite</button>
      </form>
    </section>
  </div>;
}

function Conversation({data,thread,save,busy}:{data:Detail;thread?:Thread;save:Save;busy:boolean}) {
  async function reply(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(!thread)return;
    const form=e.currentTarget;
    const result=await save('threads/'+thread.id,{type:'reply',id:crypto.randomUUID(),message:new FormData(form).get('message')});
    if(result)form.reset();
  }
  const {sale,draft}=data;
  const messages=useRef<HTMLUListElement>(null);
  useEffect(()=>{
    if(messages.current) messages.current.scrollTop=messages.current.scrollHeight;
  },[data.messages]);
  return <>
    <div className="manu-section-top">
      <div><h2>{draft.buyerName||thread?.productName||data.sku||'Consulta'}</h2><Status ok={!data.human}>{data.human?'Atención humana':'MANU'}</Status></div>
      {thread&&<button type="button" className="button button-secondary" disabled={busy} onClick={()=>void save('threads/'+thread.id,{type:'control',human:!data.human})}>{data.human?'Devolver a MANU':'Tomar conversación'}</button>}
    </div>
    {(data.sku||sale)&&<div className="manu-context">
      <div><strong>{thread?.productName||data.sku||'Compra'}</strong>{draft.quantity&&<span> · {draft.quantity} u.</span>}<small>{draft.address}</small></div>
      {sale&&<div><strong>{saleState(sale.state)} · {saleMoney(sale.totalPyg)}</strong>
        <small>Venta {sale.id}</small>{sale.orderId&&<small>Pedido {sale.orderId}</small>}
        <a className="text-button" href="#pedidos">Ir a Ventas/Pedidos <ArrowRight aria-hidden="true"/></a></div>}
    </div>}
    <ul ref={messages} className="manu-messages" aria-label="Mensajes" tabIndex={0}>
      {data.messages.map((m,i)=><li key={i} className={'manu-message manu-message-'+m.role}>
        <div><strong>{m.role==='user'?'Comprador':m.role==='human'?'Operador':'MANU'}</strong><time dateTime={m.created_at}>{dateTime.format(new Date(m.created_at))}</time></div>
        <p><ManuMessageText text={displayMessage(m)}/></p>
      </li>)}
    </ul>
    {Boolean(data.human)&&<form className="manu-form manu-reply" onSubmit={reply}>
      <label className="field">Respuesta<textarea name="message" rows={2} required maxLength={2000}/></label>
      <button disabled={busy} className="button button-primary">Enviar</button>
    </form>}
  </>;
}

export default function ManuPanel({page}:{page:'conversaciones'|'mi-bot'|'configuracion'}) {
  const [revision,refresh]=useState(0),[id,select]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const inbox=page==='conversaciones';
  const dashboard=usePortalRead<Dashboard>(inbox?null:'/manu/settings',revision);
  const threads=usePortalRead<Thread[]>(inbox?'/manu/threads':null,revision);
  const items=threads.status==='ready'?threads.data:[];
  const selected=items.some(t=>t.id===id)?id:items[0]?.id||'';
  const detail=usePortalRead<Detail>(inbox&&selected?'/manu/threads/'+selected:null,revision);
  async function save(path:string,data:unknown) {
    setBusy(true);setError('');
    try {
      await api(customerData+'/manu/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'logistics-os'},body:JSON.stringify(data)});
      refresh(v=>v+1);
      return true;
    } catch(e) {
      setError(e instanceof Error?e.message:'No se pudo guardar.');
      return false;
    } finally {setBusy(false);}
  }
  return <section className="manu-panel">
    {page==='mi-bot'&&dashboard.status!=='ready'&&<h1>MANU Comercial</h1>}
    {page!=='mi-bot'&&<div className="manu-section-top">
      <h2>{inbox?'Bandeja':'Comercio'}</h2>
      <button type="button" className="button button-secondary" disabled={busy} onClick={()=>refresh(v=>v+1)}><RefreshCw aria-hidden="true"/>Actualizar</button>
    </div>}
    {[error,...[dashboard,threads,detail].map(r=>r.status==='error'?r.message:'')].filter(Boolean).map((m,i)=><p className="notice error" role="alert" key={i}>{m}</p>)}
    {(dashboard.status==='loading'||threads.status==='loading')&&<p role="status">Cargando…</p>}
    {inbox&&threads.status==='ready'&&<div className="manu-inbox">
      <nav className="manu-surface manu-threads" aria-label="Lista de conversaciones">
        {!items.length&&<p className="empty-state">Sin conversaciones.</p>}
        {items.map(t=><button type="button" key={t.id} aria-pressed={t.id===selected} onClick={()=>select(t.id)}>
          <strong>{t.buyerName||t.productName||t.product_sku||'Consulta'}</strong>
          <small>{t.buyerName&&(t.productName||t.product_sku)?(t.productName||t.product_sku)+' · ':''}{dateTime.format(new Date(t.updated_at))}</small>
          <Status>{t.human?'Humana':t.quote_id?'Venta':'MANU'}</Status>
        </button>)}
      </nav>
      {items.length>0&&<section className="manu-surface manu-thread" aria-label="Detalle de conversación">
        {detail.status==='loading'&&<p role="status">Cargando conversación…</p>}
        {detail.status==='ready'&&<Conversation key={selected} thread={items.find(t=>t.id===selected)} data={detail.data} save={save} busy={busy}/>}
      </section>}
    </div>}
    {dashboard.status==='ready'&&(page==='mi-bot'?<Console data={dashboard.data} save={save} busy={busy}/>:<Configuration data={dashboard.data} save={save} busy={busy}/>)}
  </section>;
}
