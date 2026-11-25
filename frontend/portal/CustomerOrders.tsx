import { useState } from 'react';
import { customerBadge, customerState } from '../customer-labels';
import { customerData } from '../api';
import { usePortalRead, type CustomerPage } from './customer-data';

type OrderLine = { productId: string; sku?: string; name?: string; requested?: number; quantity?: number; delivered?: number; returned?: number };
export type CustomerOrder = {
  id: string; externalId: string; orderDate?: string; status: string; destination: string; recipientName: string;
  lines?: OrderLine[]; shipmentId?: string | null; parcels?: Array<{ id: string; code: string }>;
};
type Proof = {
  parcelId: string; providerResult: 'PENDING' | 'DELIVERED' | 'FAILED' | null;
  evidenceState: 'PENDING' | 'MISSING' | 'COMPLETE' | null;
  reportedAt?: string | null; receiverName?: string | null; kind: 'PHOTO' | 'SIGNATURE' | null; evidenceId: string | null;
};

function formatOrderDate(value: string) {
  const calendarDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (calendarDate) {
    const year = Number(calendarDate[1]);
    const month = Number(calendarDate[2]);
    const day = Number(calendarDate[3]);
    const validated = new Date(Date.UTC(year, month - 1, day));
    if (validated.getUTCFullYear() === year && validated.getUTCMonth() === month - 1 && validated.getUTCDate() === day) {
      return `${calendarDate[3]}/${calendarDate[2]}/${calendarDate[1]}`;
    }
    return value;
  }
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime()) ? value : timestamp.toLocaleDateString('es');
}

function DeliveryProofs({ order, shipmentId, revision }: { order: CustomerOrder; shipmentId: string; revision: number }) {
  const result = usePortalRead<{ items: Proof[] }>(`/quadminds/shipments/${encodeURIComponent(shipmentId)}/proofs`, revision);
  if (result.status === 'loading') return <p className="muted" role="status">Consultando comprobantes…</p>;
  if (result.status === 'error') return <p className="notice error" role="alert">{result.message}</p>;
  if (result.status !== 'ready') return null;
  if (!result.data.items.length) return <p className="muted">No hay comprobantes sincronizados para este pedido.</p>;

  const parcels = new Map<string, Proof[]>();
  for (const proof of result.data.items) {
    const group = parcels.get(proof.parcelId) ?? [];
    group.push(proof);
    parcels.set(proof.parcelId, group);
  }
  return [...parcels].map(([parcelId, proofs]) => {
    const { providerResult, reportedAt, receiverName } = proofs[0];
    const complete = proofs.some(proof => proof.evidenceState === 'COMPLETE');
    const label = providerResult === 'DELIVERED'
      ? complete ? 'Foto y firma guardadas' : 'Entrega informada, evidencia pendiente'
      : providerResult === 'FAILED' ? 'Entrega fallida según QuadMinds' : 'Resultado pendiente de sincronización';
    const code = order.parcels?.find(parcel => parcel.id === parcelId)?.code;
    return <div className="inventory-list-row" key={parcelId}>
      <span>
        <strong>{code ? `Bulto ${code}` : 'Comprobante de bulto'}</strong>
        <small>{label}{reportedAt && ` · ${new Date(reportedAt).toLocaleString('es')}`}{receiverName && ` · recibió ${receiverName}`}</small>
      </span>
      <span className="inventory-actions">{proofs.map(proof => proof.evidenceId && <a key={proof.evidenceId}
        className="button button-secondary" href={`${customerData}/customer-evidence/${encodeURIComponent(proof.evidenceId)}`}
        target="_blank" rel="noreferrer">{proof.kind === 'PHOTO' ? 'Ver foto' : proof.kind === 'SIGNATURE' ? 'Ver firma' : 'Ver comprobante'}</a>)}</span>
    </div>;
  });
}

const pageSize = 25;

export default function CustomerOrders({ revision }: { revision: number }) {
  const [page, setPage] = useState(0);
  const [search,setSearch] = useState(''), [status,setStatus] = useState('');
  const query = new URLSearchParams({q:search,status,limit:String(pageSize),offset:String(page*pageSize)});
  const [openOrder, setOpenOrder] = useState<string>();
  const result = usePortalRead<CustomerPage<CustomerOrder>>('/orders/read?' + query, revision);

  return <section className="card" aria-labelledby="customer-orders-title" aria-busy={result.status === 'loading'}>
    <div className="card-header">
      <h2 id="customer-orders-title">Pedidos logísticos</h2>
      {result.status === 'ready' && <span className="badge badge-neutral">{result.data.total}</span>}
    </div>
    <div className="customer-table-tools">
      <div className="search-field"><input aria-label="Buscar pedidos" maxLength={200} placeholder="Pedido, destinatario o destino" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}} /></div>
      <select aria-label="Estado del pedido" value={status} onChange={e=>{setStatus(e.target.value);setPage(0);}}>
        <option value="">Todos los estados</option>{['DRAFT','RESERVED','PARTIALLY_LOADED','LOADED','IN_TRANSIT','PARTIAL','DELIVERED','CANCELLED','EXCEPTION'].map(s=><option key={s} value={s}>{customerState(s)}</option>)}
      </select>
    </div>
    {result.status === 'loading' && <p className="muted" role="status">Consultando pedidos…</p>}
    {result.status === 'error' && <p className="notice error" role="alert">{result.message}</p>}
    {result.status === 'ready' && <>
      {result.data.items.length ? <div className="customer-orders">
        {result.data.items.map(order => {
          const expanded = openOrder === order.id;
          return <article key={order.id} className="customer-order">
            <header>
              <div>
                <h3>{order.externalId}</h3>
                <p>{order.recipientName} · {order.destination}</p>
                <p>{order.orderDate ? formatOrderDate(order.orderDate) : 'Fecha sin informar'}</p>
              </div>
              <span className={customerBadge(order.status)}>{customerState(order.status)}</span>
            </header>
            <div className="customer-order-lines">{order.lines?.map((line, index) => <span key={line.productId + index}>
              {line.name || line.sku || 'Producto'}{line.requested != null || line.quantity != null ? ` · solicitado ${line.requested ?? line.quantity}` : ''}
              {line.delivered != null && ` · entregado ${line.delivered}`}{!!line.returned && ` · retorno ${line.returned}`}
            </span>)}</div>
            {order.shipmentId && <div className="form-divider">
              <button type="button" className="button button-secondary" aria-expanded={expanded} aria-controls={`proofs-${order.id}`}
                onClick={() => setOpenOrder(expanded ? undefined : order.id)}>
                {expanded ? 'Ocultar comprobantes' : 'Ver comprobantes de entrega'}
              </button>
              <div id={`proofs-${order.id}`} className="customer-proof-list" hidden={!expanded}>
                {expanded && <DeliveryProofs order={order} shipmentId={order.shipmentId} revision={revision} />}
              </div>
            </div>}
          </article>;
        })}
      </div> : <p className="empty-state">Sin pedidos.</p>}
      {(page > 0 || result.data.total > pageSize) && <nav className="pagination" aria-label="Páginas de pedidos">
        <button type="button" className="button button-secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Anterior</button>
        <span>{page + 1} / {Math.max(1, Math.ceil(result.data.total / pageSize))}</span>
        <button type="button" className="button button-secondary" disabled={(page + 1) * pageSize >= result.data.total} onClick={() => setPage(page + 1)}>Siguiente</button>
      </nav>}
    </>}
  </section>;
}
