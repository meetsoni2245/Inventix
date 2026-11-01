import { useEffect, useMemo, useRef, useState } from 'react';
import { Card, CardContent, CardHeader } from '../../components/ui/Card';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../features/auth/AuthContext';
import { useOrganization } from '../../features/organization/OrganizationContext';
import { getInventory } from '../../services/api/inventory';
import { getProducts } from '../../services/api/products';
import type { InventoryItem, Product } from '../../types';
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
};

const EMPTY_DASHBOARD_DATA: DashboardData = {
  products: null,
  inventory: null,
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

    loadDashboardTenantData(organizationId, getProducts, getInventory).then(
      ({ products, inventory }) => {
      if (!active || !isCurrentDashboardRequest(requestId, requestIdRef.current)) return;
      const tenantResponses = [products, inventory];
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
        {data.products ? numberFormat.format(data.products.length) : '—'}
      </strong>
      <span className="kpi-subtext">Registered catalogue</span>
    </CardContent>
  </Card>

  <Card className="kpi-card">
    <CardContent className="kpi-card-content">
      <span className="kpi-label">Inventory retail value</span>
      <strong className="kpi-value">
        {inventoryValue === null ? '—' : currencyFormat.format(inventoryValue / 100)}
      </strong>
      <span className="kpi-subtext">At current product prices</span>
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
          : '—'}
      </strong>
      <span className="kpi-subtext">Need review</span>
    </CardContent>
  </Card>

  <Card className="kpi-card">
    <CardContent className="kpi-card-content">
      <span className="kpi-label">Today's sales</span>
      <strong className="kpi-value">
        {DASHBOARD_UNAVAILABLE_VALUE}
      </strong>
      <span className="kpi-subtext">{DASHBOARD_UNAVAILABLE_LABEL}</span>
    </CardContent>
  </Card>
</section>


      <section className="analytics-grid" aria-label="Inventory analytics">
        <Card className="chart-card">
          <CardHeader
            title="Inventory movement"
            description="Stock movement reporting is not yet enabled"
            action={<span className="chart-period">Last 7 days <span aria-hidden="true">⌄</span></span>}
          />
          <div className="chart-unavailable" role="status">
            {DASHBOARD_UNAVAILABLE_LABEL}
          </div>
        </Card>

        <Card className="movements-card">
          <CardHeader
            title="Recent stock movements"
            description="Latest recorded inventory changes"
          />
          <div className="movements-list">
            <p className="empty-list-state">{DASHBOARD_UNAVAILABLE_LABEL}</p>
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
                  {DASHBOARD_UNAVAILABLE_LABEL}
                </span>
              </div>
              <strong className="snapshot-value">
                {DASHBOARD_UNAVAILABLE_VALUE}
              </strong>
            </div>
            <div className="snapshot-row">
              <div>
                <strong className="snapshot-label">Returns to review</strong>
                <span className="snapshot-desc">
                  {DASHBOARD_UNAVAILABLE_LABEL}
                </span>
              </div>
              <strong className="snapshot-value">
                {DASHBOARD_UNAVAILABLE_VALUE}
              </strong>
            </div>
            <div className="snapshot-row">
              <div>
                <strong className="snapshot-label">Suppliers</strong>
                <span className="snapshot-desc">{DASHBOARD_UNAVAILABLE_LABEL}</span>
              </div>
              <strong className="snapshot-value">
                {DASHBOARD_UNAVAILABLE_VALUE}
              </strong>
            </div>
          </div>
        </Card>
      </section>

    </main>
  );
}

export default DashboardPage;
