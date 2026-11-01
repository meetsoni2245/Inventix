import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../features/auth/AuthContext';

export function Sidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const { logout: clearSession } = useAuth();

  function logout() {
    clearSession();
    navigate('/login');
  }

  const navItems = [
    { label: 'Dashboard', to: '/dashboard', enabled: true },
    { label: 'Products', to: '/products', enabled: true },
    { label: 'Inventory', to: '/inventory', enabled: true },
    { label: 'Sales', to: '/sales', enabled: false },
    { label: 'Suppliers', to: '/suppliers', enabled: true },
    { label: 'Returns', to: '/returns', enabled: false },
    { label: 'AI Insights', to: '/insights', enabled: true },
    { label: 'Purchase Orders', to: '/purchase-orders', enabled: false },
  ];

  return (
    <aside className="sidebar" role="navigation" aria-label="Main navigation">
      <Link to="/dashboard" className="sidebar-brand" aria-label="Inventix home">
        INVENTIX
      </Link>
      <nav className="sidebar-nav" aria-label="Workspace">
        {navItems.map((item) => (
          item.enabled ? (
            <Link
              key={item.to}
              to={item.to}
              className={`nav-item ${location.pathname === item.to ? 'nav-active' : ''}`}
              aria-current={location.pathname === item.to ? 'page' : undefined}
            >
              {item.label}
            </Link>
          ) : (
            <button
              key={item.to}
              type="button"
              disabled
              className="nav-item nav-disabled"
              aria-disabled="true"
              title="Module not yet available"
            >
              {item.label}
            </button>
          )
        ))}
      </nav>
      <p className="sidebar-description">
        Keep stock, sales and purchasing in one clear workspace.
      </p>
      <div className="sidebar-footer">
        <button type="button" className="sidebar-logout" onClick={logout}>
          Log out
        </button>
      </div>
    </aside>
  );
}

export default Sidebar;
