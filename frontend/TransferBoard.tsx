import {useEffect,useState} from 'react';
import {api,customerData} from './api';
import {usePortalRead,type CustomerPage} from './portal/customer-data';
type Product={id:string;name:string;sku:string;ownQuantity:number};
type Line={productId:string;sku:string;name:string;quantity:number;received:number;tracking:string};
type Transfer={id:string;state:string;revision:string;destination:string;commerce:string;created:string;items:Line[]};
type Board={destinations:{id:string;name:string}[];transfers:Transfer[]};
const labels:Record<string,string>={PREPARED:'En preparación',TRANSIT:'En tránsito',DIFFERENCE:'Con diferencias',RECEIVED:'Recibido',CANCELLED:'Cancelado'};
function downloadRemito(t:Transfer){
  const text=['Remito '+t.id,'Comercio: '+t.commerce,'Destino: '+t.destination,'Fecha: '+new Date(t.created).toLocaleString('es'),
    'Estado: '+labels[t.state],...t.items.map(i=>i.sku+' · '+i.name+' · previstas '+i.quantity+' · recibidas '+i.received)].join('\r\n');
  const url=URL.createObjectURL(new Blob(['\uFEFF',text],{type:'text/plain;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download='Remito-'+t.id+'.txt';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export default function TransferBoard({staff=false,onChange}:{staff?:boolean;onChange?:()=>unknown}){
  const path=staff?'/api/inventory/transfers':customerData+'/transfers';
  const [board,setBoard]=useState<Board>(),[error,setError]=useState(''),[busy,setBusy]=useState(false),[rev,refresh]=useState(0);
  const [search,setSearch]=useState(''),[dest,setDest]=useState(''),[cart,setCart]=useState<(Product&{qty:number})[]>([]);
  const [draft,setDraft]=useState(()=>crypto.randomUUID()),[open,setOpen]=useState(''),[counts,setCounts]=useState<Record<string,string>>({}),[serials,setSerials]=useState<Record<string,string>>({});
  const products=usePortalRead<CustomerPage<Product>>(staff?null:'/inventory/products?own=positive&active=1&limit=25&q='+encodeURIComponent(search),rev);
  useEffect(()=>{const c=new AbortController();api<Board>(path,{signal:c.signal}).then(data=>{if(!c.signal.aborted)setBoard(data)}).catch(e=>{if(!c.signal.aborted)setError(e.message)});return()=>c.abort()},[rev,path]);
  async function send(route:string,body:unknown){
    if(busy)return;
    setBusy(true);setError('');
    try{
      await api(path+route,{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'logistics-os'},body:JSON.stringify(body)});
      if(route==='/prepare'){setCart([]);setDraft(crypto.randomUUID())}
      setOpen('');refresh(r=>r+1);await onChange?.();
    }catch(e){setError(e instanceof Error?e.message:'No se pudo guardar.')}finally{setBusy(false)}
  }
  return <section className="card"><div className="card-header"><h2>{staff?'Traslados desde comercios':'Envíos a NEXORA'}</h2><button className="text-button" onClick={()=>{setError('');refresh(r=>r+1)}}>Actualizar envíos</button></div>
    {error&&<p className="notice error" role="alert">{error}</p>}{!board&&!error&&<p role="status">Cargando envíos…</p>}
    {!staff&&board&&<form className="merchant-editor" onSubmit={e=>{e.preventDefault();void send('/prepare',{id:draft,locationId:dest,items:cart.map(p=>({productId:p.id,quantity:p.qty}))})}}>
      <div className="merchant-fields"><label>Depósito de destino<select required value={dest} onChange={e=>setDest(e.target.value)}><option value="">Elegir depósito</option>{board.destinations.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
      <label>Buscar en mi depósito<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="SKU o producto" /></label>
      <label>Agregar producto<select value="" onChange={e=>{const p=products.status==='ready'&&products.data.items.find(i=>i.id===e.target.value);if(p)setCart([...cart,{...p,qty:1}])}}><option value="">Elegir producto</option>{products.status==='ready'&&products.data.items.filter(p=>!cart.some(c=>c.id===p.id)).map(p=><option key={p.id} value={p.id}>{p.sku} · {p.name} ({p.ownQuantity})</option>)}</select></label></div>
      {products.status==='error'&&<p role="alert">{products.message}</p>}
      {products.status==='ready'&&!products.data.total&&<p className="muted">Sin stock propio para esta búsqueda.</p>}
      {cart.map(p=><div key={p.id} className="merchant-fields"><label>{p.sku} · {p.name}<input type="number" required min="1" max={Math.min(100000,p.ownQuantity)} value={p.qty||''} onChange={e=>setCart(cart.map(i=>i.id===p.id?{...i,qty:Number(e.target.value)}:i))}/></label><button type="button" className="text-button" onClick={()=>setCart(cart.filter(i=>i.id!==p.id))}>Quitar</button></div>)}
      <button className="button button-primary" disabled={busy||!cart.length||!dest}>Reservar y preparar remito</button></form>}
    {board&&!board.transfers.length&&<p className="empty-state">Todavía no hay traslados.</p>}
    {board?.transfers.map(t=><article className="customer-order" key={t.id}><h3>Remito {t.id.slice(0,8).toUpperCase()}</h3><span className="badge badge-neutral">{labels[t.state]}</span>
      <p>{staff&&t.commerce+' · '}{t.destination} · {new Date(t.created).toLocaleDateString('es')}</p>
      <button className="text-button" onClick={()=>downloadRemito(t)}>Descargar remito</button>
      <ul>{t.items.map(i=><li key={i.productId}><strong>{i.sku} · {i.name}</strong> · {i.quantity} {t.state==='PREPARED'?'reservadas':'previstas'}{['DIFFERENCE','RECEIVED'].includes(t.state)&&' · '+i.received+' recibidas'}{t.state==='DIFFERENCE'&&i.quantity!==i.received&&<strong> · {Math.abs(i.quantity-i.received)} {i.quantity>i.received?'faltantes':'de más'}</strong>}</li>)}</ul>
      {!staff&&t.state==='PREPARED'&&<div className="heading-actions"><button className="button button-primary" disabled={busy} onClick={()=>void send('/'+t.id+'/dispatch',{})}>Confirmar entrega al transporte</button><button className="button button-secondary" disabled={busy} onClick={()=>void send('/'+t.id+'/cancel',{})}>Cancelar preparación</button></div>}
      {staff&&['TRANSIT','DIFFERENCE'].includes(t.state)&&(open!==t.id?<button className="button button-primary" onClick={()=>{setOpen(t.id);setCounts({});setSerials({})}}>Registrar recepción</button>:
      <form onSubmit={e=>{e.preventDefault();void send('/receive',{id:t.id,revision:t.revision,commandId:crypto.randomUUID(),items:t.items.map(i=>({productId:i.productId,quantity:Number(counts[i.productId]),...(i.tracking==='SERIAL'?{serials:(serials[i.productId]||'').split('\n').map(s=>s.trim()).filter(Boolean)}:{})}))})}}>
      {t.items.map(i=><div className="merchant-fields" key={i.productId}><label>Recibido ahora · {i.sku}<input type="number" required min={0} max={100000} value={counts[i.productId]??''} onChange={e=>setCounts({...counts,[i.productId]:e.target.value})}/></label>{i.tracking==='SERIAL'&&<label>Series, una por línea<textarea value={serials[i.productId]??''} onChange={e=>setSerials({...serials,[i.productId]:e.target.value})}/></label>}</div>)}
      <button className="button button-primary" disabled={busy}>Confirmar cantidades recibidas</button></form>)}
    </article>)}
  </section>
}

