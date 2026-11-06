import { useEffect, useMemo, useRef, useState } from 'react';
import { Card, CardContent, CardHeader } from '../../components/ui/Card';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../features/auth/AuthContext';
import { useOrganization } from '../../features/organization/OrganizationContext';
import { getInventory } from '../../services/api/inventory';
import { getProducts } from '../../services/api/products';
import { getSales } from '../../services/api/sales';
import { getSuppliers } from '../../services/api/suppliers';
import { getPurchaseOrders } from '../../services/api/purchase-orders';
import { getReturns } from '../../services/api/returns';
import { getStockEvents } from '../../services/api/stock-events';
import type { InventoryItem, Product, PurchaseOrder, ReturnItem, Sale, StockEvent, Supplier } from '../../types';
import { canLoadTenantDashboard, getOrganizationContextMessage } from '../../features/organization/selection';
import {
  DASHBOARD_UNAVAILABLE_LABEL,
  DASHBOARD_UNAVAILABLE_VALUE,
  getVisibleDashboardState,
  isCurrentDashboardRequest,
  loadDashboardTenantData,
  type OrganizationDashboardState,
} from './dashboard-state';

type DashboardData = {
  products: Product[] | null;
  inventory: InventoryItem[] | null;
  sales: Sale[] | null;
  suppliers: Supplier[] | null;
  purchaseOrders: PurchaseOrder[] | null;
  returns: ReturnItem[] | null;
  stockEvents: StockEvent[] | null;
};

const EMPTY_DASHBOARD_DATA: DashboardData = {
  products: null,
  inventory: null,
  sales: null,
  suppliers: null,
  purchaseOrders: null,
  returns: null,
  stockEvents: null,
};

const numberFormat = new Intl.NumberFormat('en-IN');
const currencyFormat = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  notation: 'compact',
  maximumFractionDigits: 2,
});

function getSettledValue<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === 'fulfilled' ? result.value : null;
}

export function DashboardPage() {
  const { isAuthenticated } = useAuth();
  const {
    selectedOrganization,
    status: organizationStatus,
    refreshOrganizations,
  } = useOrganization();
  const effectiveOrganizationStatus = isAuthenticated
    ? organizationStatus
    : 'unauthenticated';
  const [dashboardState, setDashboardState] = useState<OrganizationDashboardState<DashboardData> | null>(null);
  const requestIdRef = useRef(0);
  useEffect(() => {
    let active = true;
    const requestId = ++requestIdRef.current;

    if (
      !selectedOrganization ||
      !canLoadTenantDashboard(
        effectiveOrganizationStatus,
        selectedOrganization.organizationId,
      )
    ) {
      setDashboardState(null);
      return () => {
        active = false;
        if (isCurrentDashboardRequest(requestId, requestIdRef.current)) {
          requestIdRef.current += 1;
        }
      };
    }

    const organizationId = selectedOrganization.organizationId;
    setDashboardState({
      organizationId,
      data: EMPTY_DASHBOARD_DATA,
      isLoading: true,
      hasLoadError: false,
    });

    loadDashboardTenantData(
      organizationId, getProducts, getInventory, getSales, getSuppliers,
      getPurchaseOrders, getReturns, getStockEvents,
    ).then(
      ({ products, inventory, sales, suppliers, purchaseOrders, returns, stockEvents }) => {
      if (!active || !isCurrentDashboardRequest(requestId, requestIdRef.current)) return;
      const tenantResponses = [products, inventory, sales, suppliers, purchaseOrders, returns, stockEvents];
      const organizationContextRejected = tenantResponses.some(
        (result) =>
          result.status === 'rejected' &&
          result.reason instanceof ApiError &&
          result.reason.status === 404 &&
          result.reason.message === 'Organization not found'
      );
      const tenantRequestUnauthorized = tenantResponses.some(
        (result) =>
          result.status === 'rejected' &&
          result.reason instanceof ApiError &&
          result.reason.status === 401
      );
      if (organizationContextRejected || tenantRequestUnauthorized) {
        void refreshOrganizations();
      }

      setDashboardState({
        organizationId,
        data: {
          products: getSettledValue(products),
          inventory: getSettledValue(inventory),
          sales: getSettledValue(sales),
          suppliers: getSettledValue(suppliers),
          purchaseOrders: getSettledValue(purchaseOrders),
          returns: getSettledValue(returns),
          stockEvents: getSettledValue(stockEvents),
        },
        isLoading: false,
        hasLoadError: tenantResponses.some((result) => result.status === 'rejected'),
      });
      },
    );

    return () => {
      active = false;
      if (isCurrentDashboardRequest(requestId, requestIdRef.current)) {
        requestIdRef.current += 1;
      }
    };
  }, [
    effectiveOrganizationStatus,
    isAuthenticated,
    refreshOrganizations,
    selectedOrganization,
  ]);

  const organizationMessage = getOrganizationContextMessage(effectiveOrganizationStatus);
  const selectedOrganizationId = isAuthenticated
    ? selectedOrganization?.organizationId ?? null
    : null;
  const visibleState = getVisibleDashboardState(
    dashboardState,
    effectiveOrganizationStatus,
    selectedOrganizationId,
  );
  const data = visibleState?.data ?? EMPTY_DASHBOARD_DATA;
  const isLoading =
    visibleState?.isLoading ??
    (effectiveOrganizationStatus === 'loading' ||
      canLoadTenantDashboard(effectiveOrganizationStatus, selectedOrganizationId));
  const hasLoadError = visibleState?.hasLoadError ?? false;

  const productsById = useMemo(
    () => new Map((data.products ?? []).map((product) => [product.id, product])),
    [data.products]
  );
  const lowStockItems = useMemo(() => {
    if (!data.inventory) return null;
    return data.inventory
      .filter((item) => item.quantity <= item.reorderLevel)
      .sort((left, right) => left.quantity - right.quantity)
      .slice(0, 3);
  }, [data.inventory]);
  const inventoryValue =
    data.inventory && data.products
      ? data.inventory.reduce((total, item) => {
          const product = productsById.get(item.productId);
          return total + (product ? product.unitPriceInCents * item.quantity : 0);
        }, 0)
      : null;
  const salesValue = data.sales
    ? data.sales.reduce((total, sale) => total + sale.totalPriceInCents, 0)
    : null;
  const openPurchaseOrders = data.purchaseOrders?.filter(
    (order) => order.status !== 'received' && order.status !== 'cancelled',
  ) ?? null;
  const returnsToReview = data.returns?.filter((record) => record.status === 'pending') ?? null;
  const recentStockEvents = data.stockEvents
    ? [...data.stockEvents]
        .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
        .slice(0, 5)
    : null;
  const stockEventsByDay = data.stockEvents?.filter((event) => {
    const createdAt = Date.parse(event.createdAt);
    return Number.isFinite(createdAt) && createdAt >= Date.now() - 7 * 24 * 60 * 60 * 1000;
  }) ?? null;
  const eventQuantity = (types: string[]) => stockEventsByDay
    ?.filter((event) => types.includes(event.eventType))
    .reduce((total, event) => total + event.quantity, 0) ?? null;
  return (
    <main className="dashboard-page">
      <section className="greeting" aria-labelledby="dashboard-title">
        <div className="greeting-left">
          <h1 id="dashboard-title">Workspace overview</h1>
          <p>Here&apos;s a quick look at what&apos;s happening across your inventory and business.</p>
        </div>
      </section>

      {hasLoadError && (
        <p className="dashboard-error" role="status">
          Some dashboard information could not be loaded. Available figures are still shown.
        </p>
      )}

      {organizationMessage && (
        <p
          className="dashboard-error"
          role={effectiveOrganizationStatus === 'unauthorized' ? 'alert' : 'status'}
        >
          {organizationMessage}
        </p>
      )}

<section className="kpi-grid" aria-label="Key metrics">
  <Card className="kpi-card">
    <CardContent className="kpi-card-content">
      <span className="kpi-label">Total products</span>
      <strong className="kpi-value">
        {data.products
          ? numberFormat.format(data.products.length)
          : isLoading ? 'Loading…' : DASHBOARD_UNAVAILABLE_VALUE}
      </strong>
      <span className="kpi-subtext">
        {data.products ? 'Registered catalogue' : isLoading ? 'Loading products' : 'Catalogue unavailable'}
      </span>
    </CardContent>
  </Card>

  <Card className="kpi-card">
    <CardContent className="kpi-card-content">
      <span className="kpi-label">Inventory retail value</span>
      <strong className="kpi-value">
        {inventoryValue === null
          ? isLoading ? 'Loading…' : DASHBOARD_UNAVAILABLE_VALUE
          : currencyFormat.format(inventoryValue / 100)}
      </strong>
      <span className="kpi-subtext">
        {inventoryValue === null && !isLoading ? 'Inventory value unavailable' : 'At current product prices'}
      </span>
    </CardContent>
  </Card>

  <Card className="kpi-card">
    <CardContent className="kpi-card-content">
      <span className="kpi-label">Low-stock items</span>
      <strong className="kpi-value">
        {data.inventory
          ? numberFormat.format(data.inventory.filter(
              (item) => item.quantity <= item.reorderLevel
            ).length)
          : isLoading ? 'Loading…' : DASHBOARD_UNAVAILABLE_VALUE}
      </strong>
      <span className="kpi-subtext">
        {data.inventory ? 'Need review' : isLoading ? 'Loading inventory' : 'Inventory unavailable'}
      </span>
    </CardContent>
  </Card>

  <Card className="kpi-card">
    <CardContent className="kpi-card-content">
      <span className="kpi-label">Recorded sales value</span>
      <strong className="kpi-value">
        {salesValue === null
          ? isLoading ? 'Loading…' : DASHBOARD_UNAVAILABLE_VALUE
          : currencyFormat.format(salesValue / 100)}
      </strong>
      <span className="kpi-subtext">
        {data.sales === null
          ? isLoading ? 'Loading sales' : 'Sales unavailable'
          : data.sales.length === 0
            ? 'No sales recorded yet'
            : `Across ${numberFormat.format(data.sales.length)} sale lines`}
      </span>
    </CardContent>
  </Card>
</section>


      <section className="analytics-grid" aria-label="Inventory analytics">
        <Card className="chart-card">
          <CardHeader
            title="Stock movement"
            description="Recorded quantity changes over the last 7 days"
            action={<span className="chart-period">Last 7 days <span aria-hidden="true">⌄</span></span>}
          />
          <div className="dashboard-movement-summary">
            {stockEventsByDay === null ? <p role="status">{isLoading ? 'Loading stock events…' : 'Stock event data is unavailable.'}</p> : (
              <>
                <div><span>Stock in and returns</span><strong>{numberFormat.format(eventQuantity(['STOCK_IN', 'RETURN']) ?? 0)} units</strong></div>
                <div><span>Sales and stock out</span><strong>{numberFormat.format(eventQuantity(['SALE', 'STOCK_OUT']) ?? 0)} units</strong></div>
                <p>{stockEventsByDay.length === 0 ? 'No stock events recorded in the last 7 days.' : `${numberFormat.format(stockEventsByDay.length)} recorded events`}</p>
              </>
            )}
          </div>
        </Card>

        <Card className="movements-card">
          <CardHeader
            title="Recent stock movements"
            description="Latest recorded inventory changes"
          />
          <div className="movements-list">
            {recentStockEvents === null ? (
              <p className="empty-list-state" role="status">{isLoading ? 'Loading stock events…' : 'Stock event data is unavailable.'}</p>
            ) : recentStockEvents.length === 0 ? (
              <p className="empty-list-state">No stock events recorded yet.</p>
            ) : recentStockEvents.map((event) => {
              const product = productsById.get(event.productId);
              const time = new Date(event.createdAt);
              const eventLabel = event.eventType.replace(/_/g, ' ').toLowerCase();
              return <div className="movement-row" key={event.id}>
                <span className={`movement-icon ${event.eventType === 'SALE' || event.eventType === 'STOCK_OUT' ? 'sold' : 'received'}`} aria-hidden="true">{event.eventType === 'SALE' || event.eventType === 'STOCK_OUT' ? '−' : '+'}</span>
                <span className="movement-info"><strong className="movement-desc">{product?.name ?? 'Product unavailable'}</strong><span className="movement-meta">{eventLabel} · {Number.isNaN(time.getTime()) ? 'Date unavailable' : time.toLocaleString('en-IN')}</span></span>
                <span className="movement-amount"><strong>{numberFormat.format(event.quantity)}</strong><span>units</span></span>
              </div>;
            })}
          </div>
        </Card>
      </section>

      <section className="lower-grid" aria-label="Items needing attention and business snapshot">
        <Card className="attention-card">
          <CardHeader
            title="Needs attention"
            description="A short list of items to review"
          />
          <div className="attention-list">
            {lowStockItems?.length ? lowStockItems.map((item) => {
              const isOutOfStock = item.quantity <= 0;
              const product = productsById.get(item.productId);

              return (
                <div className="attention-row" key={item.id}>
                  <div className="attention-product">
                    <strong className="attention-name">{product?.name ?? 'Product unavailable'}</strong>
                    <span className="attention-sku">{product?.sku ?? 'SKU unavailable'}</span>
                  </div>
                  <span className="attention-qty">
                    {numberFormat.format(item.quantity)} {item.quantity === 1 ? 'unit' : 'units'}
                  </span>
                  <span className={`attention-badge ${isOutOfStock ? 'out' : 'low'}`}>
                    {isOutOfStock ? 'Out' : 'Low'}
                  </span>
                </div>
              );
            }) : (
              <p className="empty-list-state">
                {lowStockItems ? 'No items need review right now.' : isLoading ? 'Loading inventory…' : 'Inventory data is unavailable.'}
              </p>
            )}
          </div>
        </Card>

        <Card className="snapshot-card">
          <CardHeader
            title="Business snapshot"
            description="A few useful operational signals"
          />
          <div className="snapshot-list">
            <div className="snapshot-row">
              <div>
                <strong className="snapshot-label">Purchase orders</strong>
                <span className="snapshot-desc">
                  {openPurchaseOrders === null ? (isLoading ? 'Loading…' : 'Unavailable') : 'Not received or cancelled'}
                </span>
              </div>
              <strong className="snapshot-value">
                {openPurchaseOrders === null ? (isLoading ? '…' : DASHBOARD_UNAVAILABLE_VALUE) : numberFormat.format(openPurchaseOrders.length)}
              </strong>
            </div>
            <div className="snapshot-row">
              <div>
                <strong className="snapshot-label">Returns to review</strong>
                <span className="snapshot-desc">
                  {returnsToReview === null ? (isLoading ? 'Loading…' : 'Unavailable') : 'Pending requests'}
                </span>
              </div>
              <strong className="snapshot-value">
                {returnsToReview === null ? (isLoading ? '…' : DASHBOARD_UNAVAILABLE_VALUE) : numberFormat.format(returnsToReview.length)}
              </strong>
            </div>
            <div className="snapshot-row">
              <div>
                <strong className="snapshot-label">Suppliers</strong>
                <span className="snapshot-desc">{data.suppliers === null ? (isLoading ? 'Loading…' : 'Unavailable') : 'In this organization'}</span>
              </div>
              <strong className="snapshot-value">
                {data.suppliers === null ? (isLoading ? '…' : DASHBOARD_UNAVAILABLE_VALUE) : numberFormat.format(data.suppliers.length)}
              </strong>
            </div>
          </div>
        </Card>
      </section>

    </main>
  );
}

export default DashboardPage;
