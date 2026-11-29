import { useEffect,useState } from 'react';
import { api } from '../api';
import Brand from '../Brand';
type Offer={sku:string;product:{name:string;variant:string|null};assistant:string;active:boolean;
  stock:{pricePyg:number|null;sellable:number;active:boolean};
  sale:null|{id:string;state:string;totalPyg:number;freightPyg:number;orderId:string|null};
  conversation:null|{human:number;messages:{role:string;content:string}[]}};
function request<T>(path:string,token:string,body?:object){
  return api<T>('/api/customer/manu/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,
    'X-Requested-With':'logistics-os','Content-Type':'application/json'},body:body?JSON.stringify(body):undefined},{timeoutMs:45000});
}
export default function Buyer({product}:{product:string}) {
  const [key,setKey]=useState(''),[offer,setOffer]=useState<Offer>(),[error,fail]=useState(''),[busy,setBusy]=useState(false);
  const [revision,refresh]=useState(0);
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
    try{await request('events',key,{...data,id:crypto.randomUUID()});}
    catch(e){fail(e instanceof Error?e.message:'Error de atención.');}
    finally{setBusy(false);refresh(v=>v+1);}
  }
  const enabled=offer?.active && !offer.conversation?.human;
  return <main className="auth-shell"><section className="auth-card"><Brand/>
    {error&&<p role="alert" className="notice error">{error}</p>}
    {!offer&&!error&&<p role="status">Cargando producto…</p>}
    {offer&&<><h1>{offer.product.name}</h1><span>{[offer.product.variant,offer.sku].filter(Boolean).join(' · ')}</span>
      <strong>{offer.stock.pricePyg??'—'} PYG · {offer.stock.sellable} disponibles</strong>
      {!enabled&&<p role="status">{offer.conversation?.human?'Atención humana':'Atención automática pausada'}</p>}
      {offer.sale?.orderId?<p>Pedido {offer.sale.orderId} · {offer.sale.state}</p>:offer.sale?.state==='QUOTED'?<>
        <p>Flete {offer.sale.freightPyg} PYG · Total {offer.sale.totalPyg} PYG</p>
        <button className="button button-primary" disabled={!enabled||busy} onClick={()=>void send({type:'confirm',quoteId:offer.sale!.id,accepted:true,totalPyg:offer.sale!.totalPyg})}>Confirmar compra</button>
      </>:<form className="auth-form" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
        void send({type:'quote',quantity:Number(f.get('quantity')),address:f.get('address'),buyerName:f.get('buyerName'),buyerPhone:f.get('buyerPhone'),deliveryDate:f.get('deliveryDate')});}}>
        <label>Cantidad<input name="quantity" type="number" defaultValue="1" min="1" max={Math.min(200,offer.stock.sellable)} required/></label>
        <label>Nombre<input name="buyerName" maxLength={500} required/></label><label>Teléfono<input name="buyerPhone" type="tel" maxLength={80} required/></label>
        <label>Dirección<input name="address" placeholder="Calle y número, ciudad" maxLength={500} required/></label>
        <label>Fecha de entrega<input name="deliveryDate" type="date" required/></label>
        <button className="button button-primary" disabled={busy||!enabled||!offer.stock.active||!offer.stock.sellable}>Cotizar</button>
      </form>}
      <h2>{offer.assistant}</h2>
      {offer.conversation?.messages.filter(m=>m.role==='human'||!m.content.startsWith('{"type":')).map((m,i)=><p key={i}><strong>{m.role==='user'?'Vos':m.role==='human'?'Operador':offer.assistant}</strong> {m.content}</p>)}
      <form className="auth-form" onSubmit={e=>{e.preventDefault();const f=e.currentTarget;void send({type:'message',message:new FormData(f).get('message')});f.reset();}}>
        <label>Consulta<textarea name="message" required maxLength={1000}/></label><button className="button" disabled={busy}>Enviar</button></form>
      <button className="button button-secondary" disabled={busy} onClick={()=>refresh(v=>v+1)}>Actualizar conversación</button>
    </>}
  </section></main>;
}
