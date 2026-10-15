import { Link, useNavigate } from 'react-router-dom';
import { clearToken } from '../../lib/auth';

export function Sidebar() {
  const navigate = useNavigate();

  function logout() {
    clearToken();
    navigate('/login');
  }

  return (
    <aside className="sidebar">
      <strong>Inventix</strong>
      <Link to="/dashboard">Dashboard</Link>
      <Link to="/insights">AI Insights</Link>
      <button type="button" onClick={logout}>
        Log out
      </button>
    </aside>
  );
}

export default Sidebar;
