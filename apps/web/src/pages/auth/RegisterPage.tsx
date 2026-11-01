
import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { apiFetch } from '../../lib/api';
import { setToken } from '../../lib/auth';

const MIN_PASSWORD = 8;

export default function RegisterPage() {
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [updates, setUpdates] = useState(true);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');

    if (password.length < MIN_PASSWORD) {
      setError('Password must be at least 8 characters.');
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    if (!acceptedTerms) {
      setError('Please accept the Terms of Service and Privacy Policy.');
      return;
    }

    setLoading(true);

    try {
      const result = await apiFetch('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ name, email, password }),
      });

      // Adapt this if your API returns its token differently.
      if (
        result &&
        typeof result === 'object' &&
        'token' in result &&
        typeof result.token === 'string'
      ) {
        setToken(result.token);
      }

      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Registration failed.'
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="register-page">
      {/* LEFT BRAND PANEL */}
      <section className="register-brand-panel">
        <div className="register-brand">
          <div className="register-logo" aria-hidden="true">
            <svg viewBox="0 0 48 48" fill="none">
              <path d="M24 2 44 13.5v21L24 46 4 34.5v-21L24 2Z"
                fill="#398CFF"/>
              <path d="m24 2 20 11.5L24 25 4 13.5 24 2Z"
                fill="#68CBFF"/>
              <path d="M24 25v21L4 34.5v-21L24 25Z"
                fill="#2474E8"/>
              <path d="m24 11 10 6-14 8v7l14-8v-5l5 3v6L20 39l-8-5V22l12-7 5 3-10 6v5l15-9"
                stroke="#09245C"
                strokeWidth="3"
                strokeLinejoin="round"
                strokeLinecap="round"/>
            </svg>
          </div>
          <span>Inventix</span>
        </div>

        <div className="register-brand-copy">
          <h2>
            Smarter<br />
            Inventory<br />
            <span>Management</span>
          </h2>

          <p>
            Streamline your stock, sales, and suppliers
            with an intelligent inventory management
            platform.
          </p>
        </div>

        <div className="register-features">
          <div className="register-feature">
            <div className="register-feature-icon">▥</div>
            <div>
              <strong>Track Inventory</strong>
              <span>Monitor stock levels in real time</span>
            </div>
          </div>

          <div className="register-feature">
            <div className="register-feature-icon">◇</div>
            <div>
              <strong>Manage Suppliers</strong>
              <span>Keep your supply chain organized</span>
            </div>
          </div>

          <div className="register-feature">
            <div className="register-feature-icon">✦</div>
            <div>
              <strong>AI Insights</strong>
              <span>Get data-driven recommendations</span>
            </div>
          </div>
        </div>

        {/* Inventory artwork */}
        <div className="register-art" aria-hidden="true">
          <svg viewBox="0 0 420 560" fill="none">
            <defs>
              <linearGradient id="invBlue" x1="0" y1="0" x2="1" y2="1">
                <stop stopColor="#68D1FF"/>
                <stop offset="1" stopColor="#1649D7"/>
              </linearGradient>
              <linearGradient id="invDark" x1="0" y1="0" x2="1" y2="1">
                <stop stopColor="#1948B5"/>
                <stop offset="1" stopColor="#07173F"/>
              </linearGradient>
              <filter id="invShadow" x="-30%" y="-30%" width="160%" height="170%">
                <feDropShadow dx="0" dy="12" stdDeviation="10"
                  floodColor="#001039" floodOpacity=".5"/>
              </filter>
            </defs>

            {/* Warehouse frame */}
            <g filter="url(#invShadow)">
              <path d="M104 70 264 0v300L104 391V70Z"
                fill="#0A1D4C" stroke="#2468E8" strokeWidth="5"/>
              <path d="m104 130 160 91M104 225l160 91M104 320l160 91"
                stroke="#3477E7" strokeWidth="8"/>

              {/* Top shelf box */}
              <path d="m128 91 42-24 48 28-42 25-48-29Z"
                fill="#A4DFFF"/>
              <path d="m128 91 48 29v42l-48-29V91Z"
                fill="#378EF0"/>
              <path d="m176 120 42-25v42l-42 25v-42Z"
                fill="#1856C6"/>

              {/* Second shelf box */}
              <path d="m130 190 43-24 49 29-43 25-49-30Z"
                fill="#A4DFFF"/>
              <path d="m130 190 49 30v42l-49-29v-43Z"
                fill="#378EF0"/>
              <path d="m179 220 43-25v42l-43 25v-42Z"
                fill="#1856C6"/>
            </g>

            {/* Floating dashboard */}
            <g filter="url(#invShadow)">
              <path d="m38 245 194-111 150 86-194 113L38 245Z"
                fill="#1648B3" stroke="#4A91FF" strokeWidth="2"/>
              <path d="m38 245 150 88v163L38 408V245Z"
                fill="url(#invDark)" stroke="#286BEA" strokeWidth="2"/>
              <path d="m188 333 194-113v163L188 496V333Z"
                fill="#0A2059" stroke="#286BEA" strokeWidth="2"/>

              <path d="m60 273 90 52" stroke="#3994FF"
                strokeWidth="10" strokeLinecap="round"/>

              {/* Dashboard bars */}
              <g fill="#45A5FF">
                <path d="m234 386 14-8v48l-14 8v-48Z"/>
                <path d="m263 369 14-8v65l-14 8v-65Z"/>
                <path d="m292 352 14-8v83l-14 8v-83Z"/>
                <path d="m321 335 14-8v67l-14 8v-67Z"/>
                <path d="m350 318 14-8v98l-14 8v-98Z"/>
              </g>

              {/* Dashboard emblem */}
              <path d="m78 322 19-11 19 11-19 11-19-11Z"
                fill="#4EADFF"/>
              <path d="m78 322 19 11v21l-19-11v-21Z"
                fill="#1B61CE"/>
              <path d="m97 333 19-11v21l-19 11v-21Z"
                fill="#77D4FF"/>
            </g>

            {/* Bottom pallet */}
            <g filter="url(#invShadow)">
              <path d="m16 459 180-104 202 117-180 106L16 459Z"
                fill="url(#invBlue)" stroke="#4194FF" strokeWidth="2"/>
              <path d="m16 459 202 119v19L16 478v-19Z" fill="#1646B2"/>
              <path d="m218 578 180-106v19L218 597v-19Z" fill="#0B328C"/>

              {/* Main carton */}
              <path d="m64 407 56-33 69 40-56 33-69-40Z"
                fill="#B7E9FF"/>
              <path d="m64 407 69 40v66l-69-40v-66Z"
                fill="#3187EC"/>
              <path d="m133 447 56-33v66l-56 33v-66Z"
                fill="#1854BE"/>
              <path d="m96 388 17-10 27 16-17 10-27-16Z"
                fill="#F2FCFF"/>

              {/* Smaller carton */}
              <path d="m174 481 42-25 54 32-42 25-54-32Z"
                fill="#A8E1FF"/>
              <path d="m174 481 54 32v54l-54-32v-54Z"
                fill="#2877E1"/>
              <path d="m228 513 42-25v54l-42 25v-54Z"
                fill="#1049AE"/>

              {/* Parcel */}
              <path d="m269 524 30-18 40 23-30 18-40-23Z"
                fill="#A8E1FF"/>
              <path d="m269 524 40 23v36l-40-23v-36Z"
                fill="#2877E1"/>
              <path d="m309 547 30-18v36l-30 18v-36Z"
                fill="#1049AE"/>
            </g>

            {/* Clipboard */}
            <g filter="url(#invShadow)" transform="translate(300 390) rotate(7)">
              <rect width="76" height="132" rx="9"
                fill="#19449F" stroke="#65C5FF" strokeWidth="2"/>
              <rect x="7" y="12" width="62" height="111" rx="5"
                fill="#8ED3FF"/>
              <rect x="26" y="2" width="25" height="15" rx="4"
                fill="#246CE2" stroke="#B8EAFF"/>
              <g stroke="#2672D5" strokeWidth="4" strokeLinecap="round">
                <path d="M25 40h30M25 61h30M25 82h30M25 103h24"/>
              </g>
              <g fill="#1761CF">
                <rect x="13" y="34" width="8" height="8" rx="2"/>
                <rect x="13" y="55" width="8" height="8" rx="2"/>
                <rect x="13" y="76" width="8" height="8" rx="2"/>
                <rect x="13" y="97" width="8" height="8" rx="2"/>
              </g>
            </g>
          </svg>
        </div>
      </section>

      {/* RIGHT FORM PANEL */}
      <section className="register-content">
        <div className="register-card">
          <header className="register-heading">
            <h1>Create your account</h1>
            <p>
              Join Inventix and start managing your inventory smarter.
            </p>
          </header>

          <form className="register-form" onSubmit={onSubmit}>
            <div className="register-field">
              <label htmlFor="reg-name">Full Name</label>
              <input
                id="reg-name"
                name="name"
                autoComplete="name"
                placeholder="Enter your full name"
                value={name}
                onChange={e => setName(e.target.value)}
                required
              />
            </div>

            <div className="register-field">
              <label htmlFor="reg-email">Work Email</label>
              <input
                id="reg-email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="Enter your work email address"
                value={email}
                onChange={e => setEmail(e.target.value)}
                required
              />
            </div>

            <div className="register-field">
              <label htmlFor="reg-password">Password</label>
              <div className="register-password-input">
                <input
                  id="reg-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="Create a password"
                  minLength={MIN_PASSWORD}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  required
                />
                <button type="button"
                  className="register-password-toggle"
                  onClick={() => setShowPassword(v => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}>
                  {showPassword ? '◉' : '◉̸'}
                </button>
              </div>
              <p className="register-password-hint">
                Must be at least 8 characters long
              </p>
            </div>

            <div className="register-field">
              <label htmlFor="reg-confirm">Confirm Password</label>
              <div className="register-password-input">
                <input
                  id="reg-confirm"
                  name="confirmPassword"
                  type={showConfirm ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="Confirm your password"
                  value={confirmPassword}
                  onChange={e => setConfirmPassword(e.target.value)}
                  required
                />
                <button type="button"
                  className="register-password-toggle"
                  onClick={() => setShowConfirm(v => !v)}
                  aria-label={showConfirm ? 'Hide password' : 'Show password'}>
                  {showConfirm ? '◉' : '◉̸'}
                </button>
              </div>
              {confirmPassword && password !== confirmPassword && (
                <p className="register-field-error">
                  Passwords do not match.
                </p>
              )}
            </div>

            <div className="register-consents">
              <label className="register-consent">
                <input type="checkbox"
                  checked={acceptedTerms}
                  onChange={e => setAcceptedTerms(e.target.checked)}
                  required />
                <span>
                  I agree to the <Link to="/terms">Terms of Service</Link>
                  {' '}and <Link to="/privacy">Privacy Policy</Link>
                </span>
              </label>

              <label className="register-consent">
                <input type="checkbox"
                  checked={updates}
                  onChange={e => setUpdates(e.target.checked)} />
                <span>
                  Send me product updates and announcements (optional)
                </span>
              </label>
            </div>

            {error && <p className="register-error" role="alert">{error}</p>}

            <button className="register-submit" type="submit" disabled={loading}>
              {loading ? 'Creating Account…' : 'Create Account'}
            </button>
          </form>

          <div className="register-divider"><span>OR</span></div>

          <button className="register-google" type="button"
            onClick={() => setError('Google sign-in is not configured yet.')}>
            <b className="register-google-g">G</b>
            Continue with Google
          </button>

          <p className="register-signin">
            Already have an account? <Link to="/login">Sign in</Link>
          </p>
        </div>
      </section>
    </main>
  );
}
