import {useEffect,useRef,useState,type FormEvent} from 'react';
import {api} from './api';

type Line = {code:string;description:string;quantity:number;unitPrice:number;vatRate:0|5|10;unit:number};
type Identity = {kind:'RUC';number:string;taxpayerType:1|2}|{kind:'CI';number:string};
type Condition = {kind:'CASH';paymentType:1|5}|{kind:'CREDIT';dueDate:string};
type Draft = {clientId:string|null;receiver:{name:string;identity:Identity};transaction:'SERVICES'|'GOODS'|'MIXED';presence:number;condition:Condition;lines:Line[]};
type FiscalState = 'DRAFT'|'SUBMITTING'|'UNCERTAIN'|'GENERATED'|'REJECTED';
type Invoice = {id:string;revision:number;state:FiscalState;providerStatus:number|null;number:string|null;data:Draft;total:number;saleId:string|null;cdc:string|null;lotId:string|null;hasProviderDocument:boolean;files:{xml:boolean;pdf:boolean}};
type Page = {items:Invoice[];hasMore:boolean;blockers:string[];salesAvailable:boolean};
type Client = {id:string;name:string};
type Sale = {id:string;buyerName:string;state:string;paymentState:string;totalPyg:number;freightPyg:number;lines:{productId:string;name:string}[]};

const base = '/api/billing/fiscal';
const status:Record<FiscalState,string> = {DRAFT:'Borrador',SUBMITTING:'Solicitud recibida',UNCERTAIN:'Pendiente de verificar',GENERATED:'Generada en desarrollo',REJECTED:'Rechazada por FacturaSend'};
const money = new Intl.NumberFormat('es-PY',{style:'currency',currency:'PYG',maximumFractionDigits:0});
const line = ():Line => ({code:'',description:'',quantity:1,unitPrice:0,vatRate:10,unit:77});
const draft = ():Draft => ({
  clientId:null,receiver:{name:'',identity:{kind:'CI',number:''}},transaction:'SERVICES',presence:1,
  condition:{kind:'CASH',paymentType:1},lines:[line()],
});
const post = <T,>(url:string,value:unknown) => api<T>(url,{
  method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'logistics-os'},body:JSON.stringify(value),
});

export default function FiscalInvoicePanel({clients}:{clients:Client[]}) {
  const [page,setPage] = useState<Page|null>(null);
  const [offset,setOffset] = useState(0);
  const [form,setForm] = useState<Draft|null>(null);
  const [selected,setSelected] = useState<Invoice|null>(null);
  const [saleId,setSaleId] = useState('');
  const [sales,setSales] = useState<Sale[]>([]);
  const [saleData,setSaleData] = useState<Sale|null>(null);
  const [saleIdentity,setSaleIdentity] = useState<Identity>({kind:'CI',number:''});
  const [salePayment,setSalePayment] = useState('');
  const [salePresence,setSalePresence] = useState('');
  const [saleTaxes,setSaleTaxes] = useState<Record<string,{vatRate:string;unit:string}>>({});
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const key = useRef('');
  const lock = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void api<Page>(base+'?offset='+offset,{signal:controller.signal}).then(setPage).catch(reason=>{
      if (!controller.signal.aborted) setError(reason.message);
    });
    return () => controller.abort();
  },[offset]);

  useEffect(()=>{
    const controller=new AbortController();
    void api<{items:Sale[]}>('/api/sales?limit=100',{signal:controller.signal}).then(result=>{
      setSales(result.items.filter(sale=>sale.state==='CONFIRMED'&&sale.paymentState==='VERIFIED'));
    }).catch(()=>{});
    return ()=>controller.abort();
  },[]);

  async function run(operation:()=>Promise<void>) {
    if(lock.current)return;
    lock.current=true;
    setBusy(true);
    setError('');
    try {await operation();}
    catch(reason) {setError(reason instanceof Error ? reason.message : 'No se pudo completar la acción.');}
    finally {lock.current=false;setBusy(false);}
  }

  function accept(result:Invoice) {
    setSelected(result);
    setSaleData(null);
    setForm(null);
    setPage(page=>page && ({
      ...page,items:page.items.some(item=>item.id===result.id)
        ? page.items.map(item=>item.id===result.id?result:item)
        : offset===0?[result,...page.items].slice(0,50):page.items,
    }));
  }

  function save(event:FormEvent) {
    event.preventDefault();
    if(!form)return;
    const id=key.current;
    const revision=selected?.revision??0;
    void run(async()=>accept(await post<Invoice>(base+'/'+id,{revision,data:form})));
  }

  function editLine(index:number,change:Partial<Line>) {
    setForm(current=>current && {...current,lines:current.lines.map((item,i)=>i===index?{...item,...change}:item)});
  }

  function change(change:Partial<Draft>) {
    setForm(current=>current && {...current,...change});
  }

  function openNew() {
    key.current=crypto.randomUUID();
    setSelected(null);
    setSaleData(null);
    setError('');
    setForm(draft());
  }

  function download(invoice:Invoice,kind:'xml'|'pdf') {
    void run(async()=>{
      const response=await fetch(base+'/'+invoice.id+'/files/'+kind);
      if(!response.ok) {
        const body=await response.json().catch(()=>null);
        throw new Error(body?.error?.message??'No se pudo obtener el archivo.');
      }
      const url=URL.createObjectURL(await response.blob());
      const link=document.createElement('a');
      link.href=url;
      link.download='factura-desarrollo-'+(invoice.number??invoice.id)+'.'+kind;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
  }

  return <section className="card">
    <div className="billing-actions">
      <h2>Facturas de desarrollo</h2>
      {!form&&!selected&&<button className="button button-primary" onClick={openNew} disabled={busy}>Nueva factura</button>}
      {(form||selected)&&<button className="text-button" disabled={busy} onClick={()=>{setForm(null);setSelected(null);setError('');}}>Volver a facturas</button>}
    </div>
    {error&&<p role="alert" className="notice error">{error}</p>}
    {page&&page.blockers.length>0&&<ul className="billing-status">{page.blockers.map(blocker=><li key={blocker}>{blocker}</li>)}</ul>}
    {!page&&!error&&<p role="status">Cargando facturas…</p>}
    {page&&!form&&!selected&&<>
      {page.salesAvailable&&<form className="billing-actions" onSubmit={event=>{
        event.preventDefault();
        void run(async()=>{
          try {accept(await post<Invoice>(base+'/sale',{saleId}));}
          catch(reason) {
            if((reason as {code?:string}).code!=='FISCAL_SALE_DATA_REQUIRED')throw reason;
            const sale=await api<Sale>(`/api/sales/${encodeURIComponent(saleId)}`);
            setSaleData(sale);
            setSaleIdentity({kind:'CI',number:''});
            setSaleTaxes({});
            setSalePresence('');
            setSalePayment('');
          }
        });
      }}>
        <label className="field">Venta confirmada<input list="billing-confirmed-sales" required value={saleId} onChange={event=>setSaleId(event.target.value)}/>
          <datalist id="billing-confirmed-sales">{sales.map(sale=><option value={sale.id} key={sale.id}>{sale.buyerName} · {money.format(sale.totalPyg)}</option>)}</datalist>
        </label>
        <button className="button button-secondary" disabled={busy}>Preparar desde venta</button>
      </form>}
      {saleData&&<form className="stack" onSubmit={event=>{
        event.preventDefault();
        void run(async()=>{
          const tax=(key:string)=>({vatRate:Number(saleTaxes[key]?.vatRate),unit:Number(saleTaxes[key]?.unit)});
          await post(base+'/sale/'+saleData.id+'/data',{
            receiver:saleIdentity,presence:Number(salePresence),paymentType:Number(salePayment),
            lines:saleData.lines.map(item=>({productId:item.productId,...tax(item.productId)})),
            freight:saleData.freightPyg?tax('freight'):null,
          });
          accept(await post<Invoice>(base+'/sale',{saleId:saleData.id}));
          setSaleData(null);
        });
      }}>
        <h3>Datos fiscales de {saleData.buyerName}</h3>
        <div className="client-form-grid">
          <label className="field">Tipo de identificación<select value={saleIdentity.kind} onChange={event=>setSaleIdentity(event.target.value==='RUC'?{kind:'RUC',number:'',taxpayerType:1}:{kind:'CI',number:''})}>
            <option value="CI">Cédula</option><option value="RUC">RUC</option>
          </select></label>
          <label className="field">Identificación fiscal<input required value={saleIdentity.number} onChange={event=>setSaleIdentity({...saleIdentity,number:event.target.value})}/></label>
          {saleIdentity.kind==='RUC'&&<label className="field">Tipo de contribuyente<select value={saleIdentity.taxpayerType} onChange={event=>setSaleIdentity({...saleIdentity,taxpayerType:Number(event.target.value) as 1|2})}>
            <option value={1}>Persona física</option><option value={2}>Persona jurídica</option>
          </select></label>}
          <label className="field">Presencia<select required value={salePresence} onChange={event=>setSalePresence(event.target.value)}>
            <option value="">Seleccionar</option><option value="1">Presencial</option><option value="2">Electrónica</option><option value="3">Telefónica</option>
          </select></label>
        </div>
        {[...saleData.lines.map(item=>({id:item.productId,name:item.name})),...(saleData.freightPyg?[{id:'freight',name:'Flete'}]:[])].map(item=><fieldset key={item.id} className="client-form-grid">
          <legend>{item.name}</legend>
          <label className="field">IVA<select required value={saleTaxes[item.id]?.vatRate??''} onChange={event=>setSaleTaxes({...saleTaxes,[item.id]:{unit:saleTaxes[item.id]?.unit??'',vatRate:event.target.value}})}>
            <option value="">Seleccionar</option><option value="10">10 %</option><option value="5">5 %</option><option value="0">Exento</option>
          </select></label>
          <label className="field">Código de unidad<input type="number" min={1} max={9999} required value={saleTaxes[item.id]?.unit??''}
            onChange={event=>setSaleTaxes({...saleTaxes,[item.id]:{vatRate:saleTaxes[item.id]?.vatRate??'',unit:event.target.value}})}/></label>
        </fieldset>)}
        <label className="field">Medio del pago verificado<select required value={salePayment} onChange={event=>setSalePayment(event.target.value)}>
          <option value="">Seleccionar</option><option value="1">Efectivo</option><option value="5">Transferencia</option>
        </select></label>
        <div className="billing-actions">
          <button type="button" className="text-button" onClick={()=>setSaleData(null)} disabled={busy}>Cancelar</button>
          <button className="button button-primary" disabled={busy}>Guardar y revisar factura</button>
        </div>
      </form>}
      {page.items.length===0?<p className="empty-state">No hay facturas de desarrollo.</p>:<div className="table-wrap">
        <table><thead><tr><th>Receptor</th><th>Número</th><th>Estado</th><th>Total</th><th>Acción</th></tr></thead>
          <tbody>{page.items.map(item=><tr key={item.id}><td>{item.data.receiver.name}</td><td>{item.number??'—'}</td><td>{status[item.state]}</td><td>{money.format(item.total)}</td>
            <td><button className="text-button" disabled={busy} onClick={()=>{setSelected(item);setError('');}}>Abrir</button></td></tr>)}</tbody>
        </table>
      </div>}
      {(offset>0||page.hasMore)&&<div className="billing-actions">
        <button className="text-button" disabled={busy||offset===0} onClick={()=>setOffset(offset-50)}>Anterior</button>
        <button className="text-button" disabled={busy||!page.hasMore} onClick={()=>setOffset(offset+50)}>Siguiente</button>
      </div>}
    </>}
    {form&&<form className="stack" onSubmit={save}>
      <fieldset disabled={busy}>
        <div className="client-form-grid">
          <label className="field">Receptor<input required maxLength={200} value={form.receiver.name} onChange={event=>change({receiver:{...form.receiver,name:event.target.value}})}/></label>
          <label className="field">Identificación<select value={form.receiver.identity.kind} onChange={event=>change({receiver:{...form.receiver,identity:event.target.value==='RUC'?{kind:'RUC',number:'',taxpayerType:1}:{kind:'CI',number:''}}})}>
            <option value="CI">Cédula</option><option value="RUC">RUC</option>
          </select></label>
          <label className="field">{form.receiver.identity.kind==='RUC'?'RUC con DV':'Número de cédula'}
            <input required maxLength={12} pattern={form.receiver.identity.kind==='RUC'?'[0-9]{1,8}[-][0-9]':'[0-9]{1,12}'} value={form.receiver.identity.number}
              onChange={event=>change({receiver:{...form.receiver,identity:{...form.receiver.identity,number:event.target.value}}})}/>
          </label>
          {form.receiver.identity.kind==='RUC'&&<label className="field">Tipo de contribuyente
            <select value={form.receiver.identity.taxpayerType} onChange={event=>change({receiver:{...form.receiver,identity:{kind:'RUC',number:form.receiver.identity.number,taxpayerType:Number(event.target.value) as 1|2}}})}>
              <option value={1}>Persona física</option><option value={2}>Persona jurídica</option>
            </select>
          </label>}
          <label className="field">Comercio asociado<select value={form.clientId??''} onChange={event=>change({clientId:event.target.value||null})}>
            <option value="">Sin comercio asociado</option>{clients.map(client=><option value={client.id} key={client.id}>{client.name}</option>)}
          </select></label>
          <label className="field">Operación<select value={form.transaction} onChange={event=>change({transaction:event.target.value==='GOODS'?'GOODS':'SERVICES'})}>
            <option value="SERVICES">Servicios</option><option value="GOODS">Mercadería</option>
          </select></label>
          <label className="field">Presencia<select value={form.presence} onChange={event=>change({presence:Number(event.target.value)})}>
            <option value={1}>Presencial</option><option value={2}>Electrónica</option><option value={3}>Telefónica</option>
          </select></label>
          <label className="field">Condición<select value={form.condition.kind} onChange={event=>change({condition:event.target.value==='CASH'?{kind:'CASH',paymentType:1}:{kind:'CREDIT',dueDate:''}})}>
            <option value="CASH">Contado</option><option value="CREDIT">Crédito</option>
          </select></label>
          {form.condition.kind==='CASH'?<label className="field">Medio de pago<select value={form.condition.paymentType} onChange={event=>change({condition:{kind:'CASH',paymentType:Number(event.target.value) as 1|5}})}>
            <option value={1}>Efectivo</option><option value={5}>Transferencia</option>
          </select></label>:<label className="field">Vencimiento<input type="date" required value={form.condition.dueDate} onChange={event=>change({condition:{kind:'CREDIT',dueDate:event.target.value}})}/></label>}
        </div>
        {form.lines.map((item,index)=><fieldset className="card" key={index}>
          <legend>Concepto {index+1}</legend>
          <div className="client-form-grid">
            <label className="field">Código<input required maxLength={50} value={item.code} onChange={event=>editLine(index,{code:event.target.value})}/></label>
            <label className="field">Descripción<input required maxLength={120} value={item.description} onChange={event=>editLine(index,{description:event.target.value})}/></label>
            <label className="field">Cantidad<input required type="number" min={1} max={1_000_000} value={item.quantity||''} onChange={event=>editLine(index,{quantity:Number(event.target.value)})}/></label>
            <label className="field">Precio unitario con IVA (Gs.)<input required type="number" min={1} value={item.unitPrice||''} onChange={event=>editLine(index,{unitPrice:Number(event.target.value)})}/></label>
            <label className="field">IVA<select value={item.vatRate} onChange={event=>editLine(index,{vatRate:Number(event.target.value) as Line['vatRate']})}>
              <option value={10}>10 %</option><option value={5}>5 %</option><option value={0}>Exento</option>
            </select></label>
            <label className="field">Código de unidad<input required type="number" min={1} max={9999} value={item.unit||''} onChange={event=>editLine(index,{unit:Number(event.target.value)})}/></label>
          </div>
          <button type="button" className="text-button" disabled={form.lines.length===1} onClick={()=>change({lines:form.lines.filter((_,i)=>i!==index)})}>Quitar concepto</button>
        </fieldset>)}
        <div className="billing-actions">
          <button type="button" className="button button-secondary" disabled={form.lines.length>=100} onClick={()=>change({lines:[...form.lines,line()]})}>Agregar concepto</button>
          <strong>Total {money.format(form.lines.reduce((sum,item)=>sum+item.quantity*item.unitPrice,0))}</strong>
          <button className="button button-primary">Guardar borrador</button>
        </div>
      </fieldset>
    </form>}
    {selected&&!form&&<div className="stack">
      <dl className="client-details">
        <div><dt>Receptor</dt><dd>{selected.data.receiver.name}</dd></div>
        <div><dt>Identificación</dt><dd>{selected.data.receiver.identity.number}</dd></div>
        <div><dt>Estado</dt><dd>{status[selected.state]}</dd></div>
        <div><dt>Condición</dt><dd>{selected.data.condition.kind==='CASH'?'Contado':'Crédito · '+selected.data.condition.dueDate}</dd></div>
        <div><dt>Total</dt><dd>{money.format(selected.total)}</dd></div>
        {selected.saleId&&<div><dt>Venta</dt><dd>{selected.saleId}</dd></div>}
        {selected.number&&<div><dt>Número</dt><dd>{selected.number}</dd></div>}
        {selected.providerStatus===-1&&<div><dt>Proveedor</dt><dd>Borrador en FacturaSend</dd></div>}
        {selected.providerStatus===4&&<div><dt>Proveedor</dt><dd>Documento rechazado</dd></div>}
        {selected.lotId&&<div><dt>Lote</dt><dd>{selected.lotId}</dd></div>}
        {selected.cdc&&<div><dt>CDC</dt><dd>{selected.cdc}</dd></div>}
      </dl>
      <div className="table-wrap"><table><thead><tr><th>Concepto</th><th>Cantidad</th><th>Precio</th><th>IVA</th></tr></thead>
        <tbody>{selected.data.lines.map((item,index)=><tr key={index}><td>{item.description}</td><td>{item.quantity}</td><td>{money.format(item.unitPrice)}</td><td>{item.vatRate}%</td></tr>)}</tbody>
      </table></div>
      <div className="billing-actions">
        {selected.state==='DRAFT'&&!selected.saleId&&<button className="button button-secondary" disabled={busy} onClick={()=>{key.current=selected.id;setForm(selected.data);}}>Editar</button>}
        {selected.state==='DRAFT'&&<button className="button button-primary" disabled={busy||!page||page.blockers.length>0}
          onClick={()=>void run(async()=>accept(await post<Invoice>(base+'/'+selected.id+'/issue',{revision:selected.revision})))}>Solicitar emisión de desarrollo</button>}
        {selected.state==='SUBMITTING'&&<button className="text-button" disabled={busy} onClick={()=>void run(async()=>{
          const latest=await api<Invoice>(base+'/'+selected.id);
          accept(latest);
        })}>Actualizar estado</button>}
        {(selected.state==='UNCERTAIN'||selected.state==='GENERATED')&&<button className="button button-secondary" disabled={busy} onClick={()=>void run(async()=>accept(await post<Invoice>(base+'/'+selected.id+'/reconcile',{})))}>Consultar FacturaSend</button>}
        {selected.hasProviderDocument&&<>
          <button className="text-button" disabled={busy} onClick={()=>download(selected,'xml')}>Descargar XML</button>
          <button className="text-button" disabled={busy} onClick={()=>download(selected,'pdf')}>Descargar KuDE</button>
        </>}
      </div>
    </div>}
  </section>;
}
