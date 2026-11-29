import { customerState } from './customer-labels';

export type SaleRecord = {
  id:string; clientId:string; clientName:string; buyerName:string; buyerPhone?:string; destination:string;
  coverageZone:string; deliveryDate:string; windowStart?:string|null; windowEnd?:string|null;
  freightPyg:number; totalPyg:number; state:string; paymentState:string; expiresAt:string|null;
  orderId:string|null; operationalState:string|null; paymentReference?:string|null; paymentSource?:string|null;
  paidAt:string|null; lines:{productId:string;sku:string;name:string;quantity:number;pricePyg:number}[];
};
const money = new Intl.NumberFormat('es-PY',{style:'currency',currency:'PYG',maximumFractionDigits:0});
export const saleMoney = (value:number) => money.format(value);
const saleTime = (value:string) => new Date(value).toLocaleString('es-PY',{timeZone:'America/Asuncion'});
const labels:Record<string,string>={QUOTED:'Cotizada',AWAITING_PAYMENT:'Esperando pago',CONFIRMED:'Confirmada',
  CANCELLED:'Cancelada',EXPIRED:'Vencida',PENDING:'Pendiente',VERIFIED:'Verificado',REFUND_PENDING:'Reembolso pendiente'};
export const saleState = (value:string) => labels[value]??customerState(value);
export function SaleDetails({sale,staff=false}:{sale:SaleRecord;staff?:boolean}) {
  return <>
    <dl className="sales-facts">
      <div><dt>Comprador</dt><dd>{sale.buyerName}{staff && sale.buyerPhone && <small>{sale.buyerPhone}</small>}</dd></div>
      <div><dt>Entrega</dt><dd>{sale.destination}<small>{sale.coverageZone} · {sale.deliveryDate}{sale.windowStart && ' · '+sale.windowStart+'–'+sale.windowEnd}</small></dd></div>
      <div><dt>Pago</dt><dd><span>{saleState(sale.paymentState)}</span>{staff && sale.paymentReference && <small>{sale.paymentSource} · {sale.paymentReference}</small>}{sale.paidAt && <small>{saleTime(sale.paidAt)}</small>}</dd></div>
      {sale.state==='AWAITING_PAYMENT' && sale.expiresAt && <div><dt>Reserva hasta</dt><dd>{saleTime(sale.expiresAt)}</dd></div>}
      {sale.operationalState && <div><dt>Pedido operativo</dt><dd>{saleState(sale.operationalState)}</dd></div>}
    </dl>
    <div className="table-wrap"><table><thead><tr><th>SKU</th><th>Unidades</th><th>Precio unitario</th></tr></thead>
      <tbody>{sale.lines.map(line=><tr key={line.productId}><td>{line.sku}<small>{line.name}</small></td><td>{line.quantity}</td><td>{saleMoney(line.pricePyg)}</td></tr>)}</tbody>
    </table></div>
    <dl className="sales-facts"><div><dt>Flete</dt><dd>{saleMoney(sale.freightPyg)}</dd></div><div><dt>Total</dt><dd><strong>{saleMoney(sale.totalPyg)}</strong></dd></div></dl>
  </>;
}
