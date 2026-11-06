import { useAuth } from '../../features/auth/AuthContext';
import { useOrganization } from '../../features/organization/OrganizationContext';
import { Link, useLocation } from 'react-router-dom';

export function Header() {
  const { user } = useAuth();
  const {
    memberships,
    selectedOrganization,
    status,
    selectOrganization,
    refreshOrganizations,
  } = useOrganization();
  const location = useLocation();

  const displayName = user?.name?.trim() || user?.email?.split('@')[0]?.trim() || 'User';
  const pageName = [
    ['/dashboard', 'Dashboard'], ['/products', 'Products'], ['/inventory', 'Inventory'],
    ['/stock-events', 'Stock Events'], ['/sales', 'Sales'], ['/pos', 'POS'],
    ['/suppliers', 'Suppliers'], ['/purchase-orders', 'Purchase Orders'],
    ['/returns', 'Returns'], ['/replenishments', 'Replenishment'], ['/insights', 'AI Insights'],
  ].find(([path]) => location.pathname.startsWith(path))?.[1] ?? 'Workspace';

  return (
    <header className="header" role="banner">
      <nav className="breadcrumb" aria-label="Breadcrumb">
        <span>Workspace</span>
        <span aria-hidden="true">/</span>
        <span aria-current="page">{pageName}</span>
      </nav>
      <div className="organization-context-control">
        <label className="organization-context-label" htmlFor="organization-selector">
          Organization
        </label>
        <select
          id="organization-selector"
          aria-label="Organization"
          value={selectedOrganization?.organizationId ?? ''}
          disabled={
            status === 'loading' ||
            status === 'error' ||
            status === 'none' ||
            status === 'unauthorized'
          }
          onChange={(event) => selectOrganization(event.currentTarget.value)}
        >
          <option value="" disabled>
            {status === 'loading'
              ? 'Loading…'
              : status === 'none'
                ? 'No organization'
                : 'Select organization'}
          </option>
          {memberships.map((membership) => (
            <option key={membership.organizationId} value={membership.organizationId}>
              {membership.organizationName}
            </option>
          ))}
        </select>
        {status === 'error' && (
          <button
            type="button"
            className="organization-context-retry"
            onClick={() => void refreshOrganizations()}
          >
            Retry
          </button>
        )}
        {status === 'unauthorized' && (
          <Link className="organization-context-retry" to="/login">
            Sign in
          </Link>
        )}
      </div>
      <div className="header-user" aria-label={`Signed in as ${displayName}`}>
        <span className="user-name">{displayName}</span>
        <span className="dropdown-indicator" aria-hidden="true">▾</span>
      </div>
    </header>
  );
}

export default Header;
