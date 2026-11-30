import { useEffect,useRef,useState } from 'react';
import { api } from '../api';
import Brand from '../Brand';
import {saleMoney, saleState} from '../SaleDetails';
import ManuMessageText from './ManuMessageText';
type Draft={quantity?:number;buyerName?:string;buyerPhone?:string;address?:string;deliveryDate?:string};
type Offer={sku:string;product:{name:string;variant:string|null};assistant:string;active:boolean;
  stock:{pricePyg:number|null;sellable:number;active:boolean};
  sale:null|{id:string;state:string;totalPyg:number;freightPyg:number;orderId:string|null};
  conversation:null|{human:number;draft:Draft;messages:{role:string;content:string}[]}};
function request<T>(path:string,token:string,body?:object){
  return api<T>('/api/customer/manu/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,
    'X-Requested-With':'logistics-os','Content-Type':'application/json'},body:body?JSON.stringify(body):undefined},{timeoutMs:45000});
}
export default function Buyer({product}:{product:string}) {
  const [key,setKey]=useState(''),[offer,setOffer]=useState<Offer>(),[error,fail]=useState(''),[busy,setBusy]=useState(false);
  const [revision,refresh]=useState(0);
  const [draft,setDraft]=useState<Draft>();
  const [question,setQuestion]=useState('');
  const [editing,setEditing]=useState(false);
  const pending=useRef<{signature:string;id:string}|null>(null);
  const fields=draft??offer?.conversation?.draft??{};
  function update<K extends keyof Draft>(field:K,value:Draft[K]) {
    setDraft({...fields,[field]:value});
  }
  useEffect(()=>{
    let current=true;
    const ref='manu:'+product;
    async function open(){
      const prior=sessionStorage.getItem(ref);
      if(prior && current){setKey(prior);return;}
      const {key}=await request<{key:string}>('open',product,{});
      if(current){sessionStorage.setItem(ref,key);setKey(key);}
    }
    void open().catch(e=>current&&fail(e.message));return ()=>{current=false;};
  },[product]);
  useEffect(()=>{
    if(!key)return;
    let current=true;
    request<Offer>('product',key).then(v=>current&&setOffer(v)).catch(e=>{
      if(current){fail(e.message);if(e.status===404)sessionStorage.removeItem('manu:'+product);}
    });
    return ()=>{current=false;};
  },[key,revision,product]);
  async function send(data:object){
    setBusy(true);fail('');
    const signature=JSON.stringify(data);
    const id=pending.current?.signature===signature?pending.current.id:crypto.randomUUID();
    pending.current={signature,id};
    try{
      await request('events',key,{...data,id});
      pending.current=null;
      return true;
    } catch(e) {
      if(!(e instanceof Error) || !('code' in e) || e.code!=='REQUEST_TIMEOUT') pending.current=null;
      fail(e instanceof Error?e.message:'Error de atención.');
      return false;
    } finally{setBusy(false);refresh(v=>v+1);}
  }
  const draftQuantity=fields.quantity??1;
  const attention=offer?.conversation?.human?'Atención humana':offer?.active?'Asistencia MANU':'Consultas al comercio';
  return <main className="auth-shell manu-buyer"><section className="auth-card manu-buyer-card"><Brand/>
    {error&&<p role="alert" className="notice error">{error}</p>}
    {!offer&&!error&&<p role="status">Cargando producto…</p>}
    {offer&&<><header className="manu-buyer-product">
        <div><h1>{offer.product.name}</h1><span>{[offer.product.variant,offer.sku].filter(Boolean).join(' · ')}</span></div>
        <div><strong>{offer.stock.pricePyg===null?'—':saleMoney(offer.stock.pricePyg)}</strong><small>{offer.stock.sellable} disponibles</small></div>
      </header>

      {offer.sale?.orderId?<section className="manu-buyer-order"><strong>{saleState(offer.sale.state)}</strong><p>Pedido {offer.sale.orderId}</p></section>:offer.sale?.state==='QUOTED'&&!editing?<>
        <div className="manu-buyer-totals"><span>Flete <strong>{saleMoney(offer.sale.freightPyg)}</strong></span><span>Total <strong>{saleMoney(offer.sale.totalPyg)}</strong></span></div>
        <div className="manu-buyer-actions">
        <button className="button button-primary" disabled={busy} onClick={()=>void send({type:'confirm',quoteId:offer.sale!.id,accepted:true,totalPyg:offer.sale!.totalPyg})}>Confirmar compra</button>
        <button className="button button-secondary" disabled={busy} onClick={()=>setEditing(true)}>Editar datos</button></div>
      </>:<form className="auth-form manu-buyer-fields" onSubmit={async e=>{e.preventDefault();if(await send({type:'quote',...fields,quantity:fields.quantity??1}))setEditing(false);}}>
        <label>Cantidad<input name="quantity" type="number" value={fields.quantity??1} onChange={e=>update('quantity',e.target.valueAsNumber||undefined)} min="1" max={Math.min(200,offer.stock.sellable)} required/></label>
        <label>Fecha de entrega<input name="deliveryDate" value={fields.deliveryDate??''} onChange={e=>update('deliveryDate',e.target.value)} type="date" required/></label>
        <label>Nombre<input name="buyerName" value={fields.buyerName??''} onChange={e=>update('buyerName',e.target.value)} maxLength={500} required/></label><label>Teléfono<input name="buyerPhone" value={fields.buyerPhone??''} onChange={e=>update('buyerPhone',e.target.value)} type="tel" maxLength={80} required/></label>
        <label className="manu-buyer-address">Dirección<input name="address" value={fields.address??''} onChange={e=>update('address',e.target.value)} placeholder="Calle y número, ciudad" maxLength={500} required/></label>
        <button className="button button-primary" disabled={busy||!offer.stock.active||!offer.stock.sellable}>Cotizar</button>
      </form>}
      <details className="manu-buyer-help" open={offer.conversation?.messages.some(m=>m.role==='human'||!m.content.startsWith('{'))||undefined}>
      <summary>Necesito ayuda · {offer.assistant}</summary>
      <p role="status">{attention}</p>
      {offer.conversation?.messages.filter(m=>m.role==='human'||!m.content.startsWith('{"type":')).map((m,i)=><p key={i}><strong>{m.role==='user'?'Vos':m.role==='human'?'Operador':offer.assistant}</strong> <ManuMessageText text={m.content}/></p>)}
      <form className="auth-form" onSubmit={async e=>{e.preventDefault();if(await send({type:'message',message:question,draft:{...fields,quantity:Number.isInteger(draftQuantity)&&draftQuantity>=1&&draftQuantity<=200?draftQuantity:undefined}}))setQuestion('');}}>
        <label>Consulta<textarea name="message" value={question} onChange={e=>setQuestion(e.target.value)} required maxLength={1000}/></label><button className="button" disabled={busy}>Enviar</button></form>
      <button className="button button-secondary" disabled={busy} onClick={()=>refresh(v=>v+1)}>Actualizar conversación</button>
      </details>
    </>}
  </section></main>;
}
