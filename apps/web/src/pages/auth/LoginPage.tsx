import { FormEvent, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../features/auth/AuthContext';

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await login({ email, password });
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-panel" aria-label="Inventix sign in">
        <div className="login-brand">
          <span className="login-brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" fill="none">
              <path
                d="M16 3.5 27 9.75v12.5L16 28.5 5 22.25V9.75L16 3.5Z"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <path d="m5.5 10 10.5 6 10.5-6M16 16v12" stroke="currentColor" strokeWidth="2" />
            </svg>
          </span>
          <span>Inventix</span>
        </div>

        <div className="login-panel-copy">
          <span className="login-eyebrow">INVENTORY, IN FOCUS</span>
          <h2>Make every stock decision with confidence.</h2>
          <p>Bring your inventory and replenishment workflows into one clear view.</p>
        </div>

        <div className="login-panel-decoration" aria-hidden="true">
          <span className="login-orbit login-orbit-outer" />
          <span className="login-orbit login-orbit-inner" />
          <span className="login-orbit-core" />
          <span className="login-decoration-line login-decoration-line-one" />
          <span className="login-decoration-line login-decoration-line-two" />
        </div>

        <p className="login-panel-footer">Intelligent inventory management</p>
      </section>

      <section className="login-content">
        <div className="login-card">
          <div className="login-heading">
            <span className="login-mobile-brand">INVENTIX</span>
            <h1>Welcome back</h1>
            <p>Sign in to continue to your workspace.</p>
            {location.state?.registered && (
              <p role="status">Account created. Sign in to continue.</p>
            )}
          </div>

          <form className="login-form" onSubmit={onSubmit}>
            <div className="login-field">
              <label htmlFor="email">Email address</label>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </div>

            <div className="login-field">
              <label htmlFor="password">Password</label>
              <input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </div>

            {error ? (
              <p className="login-error" role="alert">
                {error}
              </p>
            ) : null}

            <button className="login-submit" type="submit" disabled={loading}>
              <span>{loading ? 'Signing in…' : 'Sign in'}</span>
              {!loading ? (
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M4.167 10h11.666m0 0L10 4.167M15.833 10 10 15.833"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : null}
            </button>
          </form>

          <p className="login-register">
            New to Inventix? <Link to="/register">Create an account</Link>
          </p>
        </div>
      </section>
    </main>
  );
}

export default LoginPage;
