import { useEffect, useState } from 'react';
import { ArrowRight, Bot, Boxes, ClipboardList, Download, LayoutDashboard, LogOut, MessageSquare, Package, RefreshCw, Settings } from 'lucide-react';
import Brand from './Brand';
import ClientLocations, { type ClientLocation } from './ClientLocations';
import CustomerMovements from './CustomerMovements';
import CustomerStock, { type CustomerStockFilter } from './CustomerStock';
import HelpTip from './HelpTip';
import StatCard from './StatCard';
import { customerBadge, customerState, movementLabels } from './customer-labels';
import CustomerOrders, { type CustomerOrder } from './portal/CustomerOrders';
import TransferBoard from './TransferBoard';
import CustomerProducts from './portal/CustomerProducts';
import { customerData } from './api';
import { usePortalRead, type CustomerPage } from './portal/customer-data';
import './customer-portal.css';

type CustomerUser = { id: string; name: string; clientId?: string | null };
type Movement = {
  id: string; productId?: string; action: string; quantity: number; createdAt: string;
  fromLocationName?: string | null; toLocationName?: string | null;
};
type StockSummary = {
  counts: { products: number };
  totals: Record<Exclude<CustomerStockFilter, ''>, number>;
  products: { id: string; name: string }[];
  movements: Movement[];
};
type Props = { user: CustomerUser; busy: boolean; onLogout: () => void };

const navigation = [
  { id: 'inicio', label: 'Inicio', mobile: 'Inicio', icon: LayoutDashboard },
  { id: 'productos', label: 'Productos', mobile: 'Productos', icon: Package },
  { id: 'inventario', label: 'Inventario', mobile: 'Stock', icon: Boxes },
  { id: 'conversaciones', label: 'Conversaciones', mobile: 'Chats', icon: MessageSquare },
  { id: 'mi-bot', label: 'Mi bot', mobile: 'Mi bot', icon: Bot },
  { id: 'pedidos', label: 'Ventas/Pedidos', mobile: 'Pedidos', icon: ClipboardList },
  { id: 'configuracion', label: 'Configuración', mobile: 'Ajustes', icon: Settings },
] as const;

type Section = typeof navigation[number]['id'];
type View = Section | 'inventario/movimientos' | 'inventario/propio' | 'inventario/envios';

const sections: Record<Section, { title: string; help: string }> = {
  inicio: { title: 'Mi mercadería', help: 'Resumen de tu catálogo, stock NEXORA, pedidos y movimientos.' },
  productos: { title: 'Productos', help: 'Consultá el catálogo de tu comercio por producto, SKU o código de barras.' },
  inventario: { title: 'Inventario', help: 'Consultá el stock NEXORA y gestioná las cantidades de tu depósito propio.' },
  conversaciones: { title: 'Conversaciones', help: 'La bandeja se habilitará con el motor de atención y los canales autorizados.' },
  'mi-bot': { title: 'Mi bot', help: 'La activación requiere un bot para tu comercio, conocimiento y canales verificados.' },
  pedidos: { title: 'Ventas/Pedidos', help: 'Consultá pedidos logísticos y sus comprobantes de entrega disponibles.' },
  configuracion: { title: 'Configuración', help: 'NEXORA gestiona la habilitación, la suspensión y la recuperación del acceso.' },
};
const number = new Intl.NumberFormat('es');

function currentView(): View {
  const hash = window.location.hash.slice(1);
  if (hash === 'inventario/movimientos' || hash === 'inventario/propio' || hash === 'inventario/envios') return hash;
  return navigation.find(item => item.id === hash)?.id ?? 'inicio';
}

function PortalNavigation({ section, mobile = false }: { section: Section; mobile?: boolean }) {
  return <nav className={mobile ? 'mobile-nav' : 'nav-list'} aria-label={mobile ? 'Navegación móvil' : 'Navegación del cliente'}>
    {navigation.map(({ id, label, mobile: shortLabel, icon: Icon }) =>
      <a className={'nav-link' + (section === id ? ' active' : '')} key={id} href={'#' + id} aria-label={mobile && shortLabel !== label ? label + ' · ' + shortLabel : label}
        aria-current={section === id ? 'page' : undefined}>
        <span className="nav-icon" aria-hidden="true"><Icon /></span>{mobile ? shortLabel : label}
      </a>
    )}
  </nav>;
}

function Pending({ title, sections }: { title: string; sections: string[] }) {
  return <section className="card customer-pending" aria-label={title}>
    <div className="card-header"><h2>{title}</h2><span className="badge badge-neutral">Pendiente</span></div>
    <ul className="customer-summary-list">
      {sections.map(label => <li className="customer-summary-row" key={label}><strong>{label}</strong></li>)}
    </ul>
  </section>;
}

function RecentActivity({ stock, revision }: { stock: StockSummary | undefined; revision: number }) {
  const orders = usePortalRead<CustomerPage<CustomerOrder>>('/orders/read?limit=4', revision);
  const products = new Map(stock?.products.map(product => [product.id, product.name]));

  return <div className="customer-overview">
    <section className="card">
      <div className="card-header">
        <h2>Pedidos recientes</h2>
        <a href="#pedidos" className="text-button" aria-label="Ver todos los pedidos">Ver todos<ArrowRight aria-hidden="true" /></a>
      </div>
      {orders.status === 'loading' && <p className="muted" role="status">Consultando pedidos…</p>}
      {orders.status === 'error' && <p className="notice error" role="alert">{orders.message}</p>}
      {orders.status === 'ready' && (orders.data.items.length ? <div className="customer-summary-list">
        {orders.data.items.map(order => <a className="customer-summary-row" key={order.id} href="#pedidos">
          <span><strong>{order.externalId}</strong><small>{order.recipientName}</small></span>
          <span className={customerBadge(order.status)}>{customerState(order.status)}</span>
        </a>)}
      </div> : <p className="empty-state">Sin pedidos.</p>)}
    </section>
    <section className="card">
      <div className="card-header">
        <h2>Últimos movimientos</h2>
        <a href="#inventario/movimientos" className="text-button" aria-label="Ver todos los movimientos">Ver todos<ArrowRight aria-hidden="true" /></a>
      </div>
      {stock && (stock.movements.length ? <div className="timeline">
        {stock.movements.slice(0, 5).map(movement => <div className="timeline-item" key={movement.id}>
          <span className="timeline-dot" />
          <div>
            <strong>{movementLabels[movement.action] ?? movement.action} · {movement.quantity}</strong>
            <small>{products.get(movement.productId ?? '') ?? 'Producto'} · {new Date(movement.createdAt).toLocaleDateString('es')}</small>
            {(movement.fromLocationName || movement.toLocationName) && <small>{movement.fromLocationName ?? '—'} → {movement.toLocationName ?? '—'}</small>}
          </div>
        </div>)}
      </div> : <p className="empty-state">Sin movimientos.</p>)}
    </section>
  </div>;
}

export default function CustomerPortal({ user, busy, onLogout }: Props) {
  const [view, setView] = useState(currentView);
  const [stockFilter, setStockFilter] = useState<CustomerStockFilter>('');
  const [locationFilter, setLocationFilter] = useState<ClientLocation | null>(null);
  const [revision, setRevision] = useState(0);
  const section = view === 'inventario/movimientos' || view === 'inventario/propio' || view === 'inventario/envios' ? 'inventario' : view;
  const stockView = view === 'inicio' || view === 'inventario';
  const showGlobalLogout = view !== 'configuracion' || !user.clientId;
  const stockRead = usePortalRead<StockSummary>(user.clientId && stockView ? '/inventory' : null, revision);
  const stock = stockRead.status === 'ready' ? stockRead.data : undefined;

  useEffect(() => {
    const onHashChange = () => {
      setView(currentView());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const showStock = (status: CustomerStockFilter, location: ClientLocation | null = null) => {
    setStockFilter(status);
    setLocationFilter(location);
    window.location.hash = 'inventario';
  };
  const title = sections[section].title;
  const inventoryExport = {
    path: '/inventory/export.csv' + (view === 'inventario' && locationFilter ? '?' + new URLSearchParams({ locationId: locationFilter.id }) : ''),
    label: 'Exportar inventario',
  };
  const csv = stockView ? inventoryExport : view === 'pedidos'
    ? { path: '/orders/export.csv', label: 'Exportar pedidos' }
    : view === 'inventario/movimientos' ? { path: '/inventory/movements/export.csv', label: 'Exportar movimientos' } : null;
  const canRefresh = csv || view === 'productos' || view === 'inventario/propio';
  const metrics = [
    { label: 'Productos', value: stock?.counts.products, status: '', action: 'Ver inventario completo' },
    { label: 'Disponibles', value: stock?.totals?.AVAILABLE, status: 'AVAILABLE', action: 'Ver stock disponible' },
    { label: 'Reservadas', value: stock?.totals?.RESERVED, status: 'RESERVED', action: 'Ver stock reservado' },
    { label: 'En vehículo', value: stock?.totals?.VEHICLE, status: 'VEHICLE', action: 'Ver stock en vehículo' },
    { label: 'En cuarentena', value: stock?.totals?.QUARANTINE, status: 'QUARANTINE', action: 'Ver stock en cuarentena' },
  ] as const;

  return <div className="app-shell customer-workspace">
    <aside className="sidebar" aria-label="Panel del cliente">
      <div className="brand"><Brand /><span className="brand-caption">Panel Cliente</span></div>
      <PortalNavigation section={section} />
      <div className="sidebar-footer">
        <div className="user-chip"><span className="avatar">{user.name.slice(0, 1).toUpperCase()}</span><span><strong>{user.name}</strong><small>Cliente</small></span></div>
        {showGlobalLogout && <button type="button" className="text-button signout" onClick={onLogout} disabled={busy}><LogOut aria-hidden="true" />Cerrar sesión</button>}
      </div>
    </aside>
    <main className="workspace">
      <header className="topbar">
        <div><Brand compact className="mobile-brand" /><span className="topbar-label">{user.name}</span></div>
        {showGlobalLogout && <div className="topbar-meta"><button type="button" className="text-button mobile-signout" onClick={onLogout} disabled={busy}>Salir</button></div>}
      </header>
      <div className="content">
        <div className="page-heading">
          <div className="help-label"><h1>{title}</h1><HelpTip label={title}>{sections[section].help}</HelpTip></div>
          {user.clientId && canRefresh && <div className="heading-actions">
            {view === 'inicio' && <a className="button button-primary" href="#inventario/propio"><Boxes aria-hidden="true" />Gestionar mi depósito</a>}
            {csv && <a className="button button-secondary" href={customerData + csv.path} download><Download aria-hidden="true" />{csv.label}</a>}
            <button className="button button-secondary" type="button" onClick={() => setRevision(value => value + 1)}>
              <RefreshCw aria-hidden="true" />Actualizar
            </button>
          </div>}
        </div>
        {!user.clientId ? <div className="notice error" role="alert">Esta cuenta no tiene un cliente asociado. Contactá al equipo de Nexora.</div> : <>
          {section === 'inventario' && <nav className="workspace-tabs customer-tabs" aria-label="Vistas de inventario">
            <a className="button" href="#inventario" aria-current={view === 'inventario' ? 'page' : undefined}>Stock NEXORA</a>
            <a className="button" href="#inventario/propio" aria-current={view === 'inventario/propio' ? 'page' : undefined}>Depósito propio</a>
            <a className="button" href="#inventario/envios" aria-current={view === 'inventario/envios' ? 'page' : undefined}>Enviar a NEXORA</a>
            <a className="button" href="#inventario/movimientos" aria-current={view === 'inventario/movimientos' ? 'page' : undefined}>Movimientos</a>
          </nav>}
          {stockView && <>
            {stockRead.status === 'loading' && <p className="muted" role="status">Consultando stock…</p>}
            {stockRead.status === 'error' && <p className="notice error" role="alert">{stockRead.message}</p>}
            <section className="stat-grid customer-metrics" aria-label="Resumen de cuenta">
              {metrics.map(metric => <StatCard key={metric.label} label={metric.label}
                value={metric.value == null ? '—' : number.format(metric.value)} caption={metric.action} aria-label={metric.action}
                aria-pressed={view === 'inventario' && !locationFilter && stockFilter === metric.status} onClick={() => showStock(metric.status)} />)}
            </section>
            <ClientLocations customer revision={revision} onSelect={location => showStock('', location)} />
          </>}
          {view === 'inicio' && <RecentActivity stock={stock} revision={revision} />}
          {view === 'inventario/envios' && <TransferBoard />}
          {(view === 'productos' || view === 'inventario/propio') && <CustomerProducts key={view} own={view === 'inventario/propio'}
            revision={revision} refresh={() => setRevision(v => v + 1)} />}
          {view === 'inventario' && <>
            <CustomerStock key={stockFilter + ':' + (locationFilter?.id ?? '')} revision={revision} status={stockFilter}
              locationId={locationFilter?.id} locationName={locationFilter?.name}
              onSetStatus={setStockFilter} onClearLocation={() => setLocationFilter(null)} onClearFilter={() => setStockFilter('')} />

          </>}
          {view === 'inventario/movimientos' && <CustomerMovements revision={revision} />}
          {view === 'conversaciones' && <Pending title="Bandeja" sections={['Conversaciones y atención', 'WhatsApp', 'Instagram', 'Messenger']} />}
          {view === 'mi-bot' && <Pending title="Estado del bot" sections={['Conocimiento', 'Canales', 'Activación']} />}
          {view === 'pedidos' && <>
            <CustomerOrders revision={revision} />
            <Pending title="Ventas y cobros" sections={['Órdenes de venta', 'Cobros y comprobantes comerciales']} />
          </>}
          {view === 'configuracion' && <>
            <section className="card customer-account">
              <div className="card-header"><h2>Mi acceso</h2><span className="badge badge-success">Activa</span></div>
              <dl>
                <div><dt>Usuario</dt><dd>{user.name}</dd></div>
                <div><dt>Rol</dt><dd>Cliente</dd></div>
              </dl>
              <button type="button" className="button button-secondary" onClick={onLogout} disabled={busy}><LogOut aria-hidden="true" />Cerrar sesión</button>
            </section>
            <Pending title="Administración del comercio" sections={['Usuarios', 'Marca', 'Canales']} />
          </>}
        </>}
      </div>
    </main>
    <PortalNavigation section={section} mobile />
  </div>;
}
