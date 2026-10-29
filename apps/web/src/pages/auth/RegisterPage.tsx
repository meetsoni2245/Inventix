import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { apiFetch } from '../../lib/api';
import { setToken } from '../../lib/auth';

const passwordMinLength = 8;

export function RegisterPage() {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const passwordsMatch = confirmPassword.length > 0 && password === confirmPassword;
  const passwordsMismatch = confirmPassword.length > 0 && password !== confirmPassword;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await apiFetch('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ name, email, password }),
      });
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="register-page">
      <section className="register-brand-panel" aria-label="About Inventix">
        <div className="register-brand">
          <span className="register-brand-mark" aria-hidden="true">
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

        <div className="register-brand-copy">
          <span className="register-eyebrow">INVENTORY, IN FOCUS</span>
          <h2>Smarter inventory. Better business.</h2>
          <p>
            Manage inventory and suppliers in one place, with AI-powered insights that help you
            plan what comes next.
          </p>
        </div>

        <ul className="register-features" aria-label="Inventix features">
          <li>
            <span className="register-feature-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none">
                <path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5v-9Z" />
                <path d="m4.5 7.8 7.5 4.3 7.5-4.3M12 12v8.5" />
              </svg>
            </span>
            <span>Track Inventory</span>
          </li>
          <li>
            <span className="register-feature-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none">
                <path d="M3.5 20.5h17M5 20V9l7-5 7 5v11M9 20v-6h6v6" />
                <path d="M8 10h.01M12 10h.01M16 10h.01" />
              </svg>
            </span>
            <span>Manage Suppliers</span>
          </li>
          <li>
            <span className="register-feature-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none">
                <path d="M12 3v2M12 19v2M3 12h2m14 0h2M5.64 5.64l1.42 1.42m9.88 9.88 1.42 1.42m0-12.72-1.42 1.42m-9.88 9.88-1.42 1.42" />
                <path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z" />
              </svg>
            </span>
            <span>AI Insights</span>
          </li>
        </ul>

        <div className="register-illustration" aria-hidden="true">
          <span className="register-illustration-glow" />
          <svg viewBox="0 0 520 300" fill="none">
            <path d="M52 235h416" stroke="#7195c9" strokeOpacity=".36" />
            <path d="M111 74v161m116-161v161m116-161v161m116-161v161" stroke="#8eb2e8" strokeOpacity=".54" strokeWidth="3" />
            <path d="M93 89h290M93 145h290M93 202h290" stroke="#7ea2d7" strokeOpacity=".5" strokeWidth="4" />
            <path d="M101 99h44v39h-44zM153 99h55v39h-55zM218 99h44v39h-44zM271 99h59v39h-59z" fill="#32619b" stroke="#8ab3e8" strokeOpacity=".72" />
            <path d="M101 155h64v39h-64zM174 155h43v39h-43zM226 155h67v39h-67zM302 155h43v39h-43z" fill="#244d80" stroke="#8ab3e8" strokeOpacity=".72" />
            <path d="M101 212h43v22h-43zM153 212h67v22h-67zM229 212h45v22h-45zM283 212h61v22h-61z" fill="#244d80" stroke="#8ab3e8" strokeOpacity=".72" />
            <path d="m368 63 58 16v55l-58-16V63Z" fill="#75a6e8" fillOpacity=".2" stroke="#b8d5ff" strokeOpacity=".74" />
            <path d="m381 92 11 3 8-7 12 4" stroke="#b8d5ff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="421" cy="63" r="3" fill="#9cc5ff" />
            <path d="m369 164 28-16 30 17-28 17-30-18Z" fill="#4a78b4" stroke="#a9c9f3" strokeOpacity=".65" />
            <path d="M399 182v32m-30-50v31l30 17 28-16v-31" stroke="#a9c9f3" strokeOpacity=".65" />
            <path d="m369 194 30 18 28-16" stroke="#a9c9f3" strokeOpacity=".65" />
            <path d="M53 236h416" stroke="url(#registerFloor)" strokeWidth="2" />
            <defs>
              <linearGradient id="registerFloor" x1="53" y1="236.5" x2="469" y2="236.5" gradientUnits="userSpaceOnUse">
                <stop stopColor="#6098e3" stopOpacity="0" />
                <stop offset=".5" stopColor="#8bbcff" />
                <stop offset="1" stopColor="#6098e3" stopOpacity="0" />
              </linearGradient>
            </defs>
          </svg>
        </div>

        <p className="register-brand-footer">A clearer view of your business.</p>
      </section>

      <section className="register-content" aria-labelledby="register-title">
        <div className="register-card">
          <div className="register-mobile-brand">
            <span className="register-brand-mark" aria-hidden="true">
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

          <header className="register-heading">
            <h1 id="register-title">Create your account</h1>
            <p>Set up your workspace and get started.</p>
          </header>

          <form className="register-form" onSubmit={onSubmit}>
            <div className="register-field">
              <label htmlFor="register-name">Full name</label>
              <input
                id="register-name"
                name="name"
                type="text"
                autoComplete="name"
                placeholder="Your name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </div>

            <div className="register-field">
              <label htmlFor="register-email">Work email</label>
              <input
                id="register-email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </div>

            <div className="register-field">
              <label htmlFor="register-password">Password</label>
              <div className="register-password-input">
                <input
                  id="register-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="Create a password"
                  minLength={passwordMinLength}
                  aria-describedby="register-password-hint"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
                <button
                  className="register-password-toggle"
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((visible) => !visible)}
                >
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
              <p className="register-password-hint" id="register-password-hint">
                <span
                  className={password.length >= passwordMinLength ? 'is-valid' : ''}
                  aria-hidden="true"
                >
                  {password.length >= passwordMinLength ? '✓' : '•'}
                </span>
                At least {passwordMinLength} characters
              </p>
            </div>

            <div className="register-field">
              <label htmlFor="register-confirm-password">Confirm password</label>
              <div className="register-password-input">
                <input
                  id="register-confirm-password"
                  name="confirmPassword"
                  type={showConfirmPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="Enter your password again"
                  aria-invalid={passwordsMismatch}
                  aria-describedby="register-confirm-feedback"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  required
                />
                <button
                  className="register-password-toggle"
                  type="button"
                  aria-label={showConfirmPassword ? 'Hide confirmation password' : 'Show confirmation password'}
                  aria-pressed={showConfirmPassword}
                  onClick={() => setShowConfirmPassword((visible) => !visible)}
                >
                  {showConfirmPassword ? 'Hide' : 'Show'}
                </button>
              </div>
              <p
                className={`register-confirm-feedback${passwordsMismatch ? ' is-error' : ''}${passwordsMatch ? ' is-valid' : ''}`}
                id="register-confirm-feedback"
                aria-live="polite"
              >
                {passwordsMismatch ? 'Passwords do not match.' : passwordsMatch ? 'Passwords match.' : ''}
              </p>
            </div>

            <label className="register-consent">
              <input type="checkbox" name="termsAccepted" required />
              <span>I agree to the Terms of Service and Privacy Policy.</span>
            </label>

            {error ? (
              <p className="register-error" role="alert">
                {error}
              </p>
            ) : null}

            <button className="register-submit" type="submit" disabled={loading}>
              <span>{loading ? 'Creating…' : 'Create account'}</span>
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

          <p className="register-signin">
            Already have an account? <Link to="/login">Sign in instead</Link>
          </p>
        </div>
      </section>
    </main>
  );
}

export default RegisterPage;
