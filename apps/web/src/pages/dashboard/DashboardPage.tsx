import { Link } from 'react-router-dom';

export function DashboardPage() {
  return (
    <div className="card">
      <h1>Dashboard</h1>
      <p className="muted">
        Use <Link to="/insights">AI Insights</Link> to review demand forecasts, stockout analysis,
        and advisory replenishment recommendations.
      </p>
    </div>
  );
}

export default DashboardPage;
