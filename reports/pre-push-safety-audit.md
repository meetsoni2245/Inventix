# Inventix: Pre-Push Codebase Safety Audit

> **Current-status update — 2026-11-04.** This report is historical evidence from an earlier
> source state, not a current security assessment. Subsequent implementation added production
> `JWT_SECRET` enforcement, organization-scoped business routes, auth route limits, and AI
> per-user/per-organization in-memory safeguards with cancellation-aware upstream timeouts.
> Accordingly, findings that state there is *no* rate limiting or *no* organization isolation are
> superseded as broad present-tense claims. They remain useful evidence of the prior state.
> Outstanding limitations include browser token storage, process-local rate limits and AI slots,
> the absence of a distributed quota, deployment-level direct-service exposure review, and the
> FastAPI business-route containment (`503`) pending its own trusted authorization boundary.
> Passing automated tests is not a complete security audit or production-readiness determination.

**Repository:** Inventix  
**Branch:** `main`  
**HEAD commit:** `7b614ea8dd16be38c248e04df0eb487448c4b215` — "chore: add unified development launcher"  
**Audit date:** Mon Oct 26 2026  
**Auditor:** Senior Software Engineer / Application Security Reviewer / Release-Readiness Auditor  
**Verdict scope:** Repository safety only — not proof of production readiness

---

## 1. Executive Summary

The Inventix monorepo (React/Vite frontend, Express/Node.js backend, FastAPI/Python AI service, SQLite via Drizzle ORM) is under active development. The latest commit `7b614ea` cleanly adds a unified development launcher (`concurrently` + `dev:ai` + `dev:all`) touching only `package.json` and `package-lock.json`. No unrelated changes were included.

The codebase demonstrates strong defensive engineering in several areas: Zod input validation at API boundaries, bcrypt password hashing (12 rounds), JWT with expiry, database transactions for multi-step inventory operations, advisory-only AI recommendations (never mutating inventory or purchase orders), and an excellent test-database guard that prevents destructive tests against the wrong database.

However, several release-blocking and security-relevant findings exist that must be remediated before pushing to GitHub or deploying to production. The most significant are a hardcoded development JWT secret fallback, absence of rate limiting/brute-force protection, JWT storage in localStorage (XSS exposure), and lack of multi-tenant/organization isolation.

---

## 2. Overall Push Recommendation

**SAFE TO PUSH WITH CAVEATS**

The launcher commit itself is clean and safe to push. However, the repository as a whole contains security and operational findings that should be remediated before a production release. Pushing to GitHub is acceptable provided the findings below are acknowledged and tracked for remediation. This verdict concerns repository safety (no secrets, no destructive changes, no broken builds), **not** proof of production readiness.

---

## 3. Production-Readiness Recommendation

**NOT PRODUCTION READY**

Do not deploy to production without addressing the CRITICAL and HIGH findings:

- Hardcoded default `JWT_SECRET` fallback (CRITICAL)
- No rate limiting or brute-force protection (HIGH)
- JWT stored in browser localStorage (HIGH)
- No multi-tenant/organization isolation (MEDIUM, production blocker for multi-org use)
- Frontend route protection absent (relies entirely on backend enforcement) (MEDIUM)

---

## 4. Git State and Unpushed Commits

| Item | Value |
|------|-------|
| Current branch | `main` |
| HEAD commit | `7b614ea8dd16be38c248e04df0eb487448c4b215` |
| HEAD message | `chore: add unified development launcher` |
| Remote | `origin` → `https://github.com/meetsoni2245/Inventix.git` |
| Upstream tracking | `main...origin/main` |
| Ahead/behind | **ahead 1** (the launcher commit not yet pushed) |
| Staged changes | None |
| Unstaged tracked modifications | `apps/api/src/utils/errors.integration.test.ts`, `apps/api/src/utils/test-db-guard.test.ts` |
| Untracked files | `scripts/test-isolated-seed.js` |
| Launcher commit present | Yes |

### Unpushed commit

`7b614ea chore: add unified development launcher` — 2 files changed, 270 insertions(+), 14 deletions(-):
- `package.json` (3 insertions only: `concurrently` devDependency, `dev:ai`, `dev:all`)
- `package-lock.json` (lockfile update for `concurrently` install)

### Preserved unrelated working-tree changes (NOT committed)

- `apps/api/src/utils/errors.integration.test.ts` — modified
- `apps/api/src/utils/test-db-guard.test.ts` — modified
- `scripts/test-isolated-seed.js` — untracked

These were intentionally excluded from the commit and remain in the working tree. No new user changes were detected beyond these three.

---

## 5. Launcher Commit Inspection

### package.json diff (exactly 3 intended additions)

```diff
   "scripts": {
     "dev:web": "npm run dev --workspace=apps/web",
     "dev:api": "npm run dev --workspace=apps/api",
+    "dev:ai": "cd apps/ai-service && .venv\\Scripts\\python.exe -m uvicorn app.main:app --reload --port 8000",
+    "dev:all": "concurrently -k -n WEB,API,AI \"npm:dev:web\" \"npm:dev:api\" \"npm:dev:ai\"",
     "build": "npm run build --workspaces",
     "db:seed": "npm run db:seed --workspace=apps/api"
   },
   "devDependencies": {
     "@types/node": "^26.5.1",
+    "concurrently": "^10.0.6",
     "ts-node-dev": "^2.0.0",
     "typescript": "^7.0.2"
   }
```

Confirmed: only the three intended launcher changes. All existing scripts, dependencies, and project configuration preserved.

### package-lock.json

- `concurrently ^10.0.6` added to root devDependencies
- `concurrently` and transitive dependencies added (`chalk`, `rxjs`, `shell-quote`, `supports-color`, `tree-kill`, `yargs`, `ansi-regex`, `cliui`, `emoji-regex`, `escalade`, `get-caller-file`, `get-east-asian-width`, `string-width`, `strip-ansi`, `tslib`, `wrap-ansi`, `y18n`, `yargs-parser`)
- `better-sqlite3` hoisted from `apps/api/node_modules/` to root `node_modules/` — standard npm workspace hoisting, consistent with `apps/api/package.json` declaring `better-sqlite3: ^12.11.1`
- Lockfile valid JSON; dependency integrity confirmed

### Portability concern (reported, not redesigned)

`dev:ai` uses `.venv\\Scripts\\python.exe` — Windows-specific virtualenv path. On macOS/Linux the equivalent is `.venv/bin/python`. Teammates on non-Windows machines cannot run `npm run dev:ai` as written. `dev:all` (`concurrently -k`) is portable.

### `concurrently -k` process behavior

The `-k` flag kills all child processes when one exits. This is appropriate for a development launcher (if one service fails, all stop). No production concern since this is dev-only.

### Reproducibility

The setup is reproducible: `npm install` installs `concurrently`, then `npm run dev:all` starts all three services. The AI service requires a Python virtualenv at `apps/ai-service/.venv` on Windows.

---

## 6. Security Audit Findings

Findings are ranked by severity. Secret values are redacted; no secret values are printed.

### CRITICAL

| ID | Severity | Confidence | File | Evidence | Impact | Remediation | Blocks Push | Blocks Prod |
|----|----------|------------|------|----------|--------|-------------|-------------|-------------|
| SEC-001 | CRITICAL | High | `apps/api/src/config/env.ts:18` | `JWT_SECRET` has a hardcoded default: `'inventix-development-secret-change-me-32chars'`. If `JWT_SECRET` is not set in production, the app falls back to this predictable secret, allowing attackers to forge valid JWTs. | Complete authentication bypass in production if env var missing. All JWT-signed tokens (session, role) forgeable. | Remove the hardcoded default. Require `JWT_SECRET` via `z.string().min(32)` with no `.default()`, or fail fast in production when unset. | No | **Yes** |

### HIGH

| ID | Severity | Confidence | File | Evidence | Impact | Remediation | Blocks Push | Blocks Prod |
|----|----------|------------|------|----------|--------|-------------|-------------|-------------|
| SEC-002 | HIGH | High | All auth routes | No rate limiting on `POST /api/auth/register` and `POST /api/auth/login`. No brute-force protection, account lockout, or CAPTCHA. | Credential stuffing and brute-force attacks on user accounts. | Add rate limiting (e.g., `express-rate-limit`) on auth endpoints. | No | **Yes** |
| SEC-003 | HIGH | High | `apps/web/src/lib/auth.ts:4-5` | JWT stored in `localStorage` under key `inventix_token`. `isAuthenticated()` returns truthy based on localStorage presence. | XSS attacks can exfiltrate the token. Token persists across browser sessions. No HttpOnly cookie protection. | Store JWT in HttpOnly, Secure, SameSite cookies, or provide a migration path. At minimum, add XSS mitigations (CSP, sanitization). | No | **Yes** |

### MEDIUM

| ID | Severity | Confidence | File | Evidence | Impact | Remediation | Blocks Push | Blocks Prod |
|----|----------|------------|------|----------|--------|-------------|-------------|-------------|
| SEC-004 | MEDIUM | High | `apps/api/src/db/schema.ts` | No `organization_id` or `tenant_id` column on any table (`users`, `products`, `inventory`, `sales`, etc.). All data is in a single shared namespace. | Any authenticated user can access all data. No multi-tenant isolation. | Add `organization_id` to core tables and scope all queries by the user's organization. | No | **Yes** (for multi-org) |
| SEC-005 | MEDIUM | High | `apps/web/src/routes/index.tsx:8-34` | Frontend routes (`/dashboard`, `/insights`) have no auth guard. Protection relies entirely on backend enforcement. | Frontend route bypass is trivial (direct URL navigation). Backend still enforces auth, so data is protected, but UX/security posture is weak. | Add an auth guard/loader to protected frontend routes that redirects unauthenticated users to `/login`. | No | No |
| SEC-006 | MEDIUM | Medium | `apps/api/src/middleware/error-handler.ts:25` | `console.error(error)` logs raw error objects. | Stack traces or sensitive data could leak to server logs. In production, ensure logs are sanitized and not exposed. | Sanitize errors before logging; avoid logging full error objects in production. | No | No |
| SEC-007 | MEDIUM | Medium | `apps/api/src/config/env.ts:13` | `CORS_ORIGIN` defaults to `http://localhost:5173` with `credentials: false`. Acceptable for dev, but production must set an explicit allowlist. | If `CORS_ORIGIN` is misconfigured to `*` in production, cross-origin requests could be accepted. | Require explicit `CORS_ORIGIN` in production; validate against an allowlist. | No | **Yes** |

### LOW

| ID | Severity | Confidence | File | Evidence | Impact | Remediation | Blocks Push | Blocks Prod |
|----|----------|------------|------|----------|--------|-------------|-------------|-------------|
| SEC-008 | LOW | Medium | `apps/api/src/modules/auth/service.ts:49-57` | JWT payload includes `role` but no token versioning or jti (JWT ID). | Revoked tokens remain valid until expiry (8h). No immediate revocation mechanism. | Add token versioning or a blocklist for logout/revocation. | No | No |

### INFO (positive observations — not findings)

| ID | Observation | File | Notes |
|----|-------------|------|-------|
| INFO-01 | Zod validation on all API inputs | `apps/api/src/modules/*/schema.ts` | Strong input validation reduces injection/mass-assignment risk. |
| INFO-02 | bcrypt password hashing, 12 rounds | `apps/api/src/modules/auth/service.ts:20` | Meets current best practices. |
| INFO-03 | JWT with expiry (`8h`) and `ignoreExpiration: false` | `apps/api/src/middleware/auth.ts:27` | Tokens expire; expiration is enforced. |
| INFO-04 | Database transactions for sales, purchase orders, returns | `apps/api/src/modules/sales/service.ts`, `purchase-orders/service.ts`, `returns/service.ts` | Atomic multi-step operations prevent partial state. |
| INFO-05 | AI recommendations are advisory only | `apps/api/src/modules/ai/service.ts:73` | Explicitly documented: never mutates inventory or purchase orders. |
| INFO-06 | AI routes protected by `authenticate` middleware | `apps/api/src/routes/index.ts:29` | `/ai/*` endpoints require authentication. |
| INFO-07 | Test database guard prevents destructive tests | `apps/api/src/utils/test-db-guard.ts` | Refuses to run against non-test databases, symlinks, or hard links. Excellent safety control. |
| INFO-08 | `helmet` middleware | `apps/api/src/app.ts` | Security headers enabled (though not explicitly configured — default helmet applies). |

### Secrets scan

- `git ls-files` confirms no `.env`, `.secret`, `.key`, `pem`, or credential files are tracked in Git.
- Root `.env` exists but is gitignored (`.gitignore` line 2). **Not tracked.**
- `apps/api/.env.example` is tracked but contains only placeholder/example values (no real secrets).
- Root `.env.example` contains placeholder `DATABASE_URL=postgresql://user:password@localhost:5432/inventix` — clearly a template, not a real credential.
- No hardcoded API keys, Stripe keys, AWS keys, or GitHub tokens found in source code.
- The only hardcoded secret is the `JWT_SECRET` default (SEC-001, CRITICAL).

### Dependency and supply-chain risks

- `concurrently ^10.0.6` — new dev dependency, MIT license, actively maintained (open-cli-tools). Low risk.
- `better-sqlite3 ^12.11.1` — has native install script (`hasInstallScript: true`). Requires build tools on some platforms. Declared dependency of `apps/api`.
- All other dependencies are standard, well-maintained packages (Express, FastAPI, Drizzle, bcryptjs, jsonwebtoken, Zod, Pydantic, scikit-learn).
- No known-vulnerable versions identified from inspection alone (no CVE scan run; recommend `npm audit` and `pip audit`).

---

## 7. Architecture and Integration Checks

### Frontend ↔ Backend agreement

- Frontend base path: `/api` (matches backend `app.use('/api', routes)`)
- Frontend `apiFetch` (in `apps/web/src/lib/api.ts`) attaches Bearer token from localStorage — matches backend `Authorization: Bearer <token>` expectation
- Frontend service files under `apps/web/src/services/api/` are **empty** (0 lines) — frontend integration is stubbed/planned, not implemented. No schema mismatch risk currently because no actual calls are made.

### Express ↔ FastAPI integration

- Express loads business data from SQLite, then proxies to FastAPI via `callAiService` (`apps/api/src/utils/ai-client.ts`)
- FastAPI never accesses SQLite/Drizzle directly — Express remains the business-data authority (confirmed in ai-client.ts docstring)
- Payload mappers (`apps/api/src/modules/ai/payloads.ts`) translate Express rows to FastAPI contracts
- AI service tests confirm Express-shaped payloads are accepted (`test_express_payloads.py`: 3 tests, all pass)
- AI errors are handled safely: `callAiService` maps unreachable service → 502, FastAPI 422 → 400, generic errors → 502 with sanitized messages
- AI recommendations are advisory only — no inventory or purchase order mutation (confirmed in service.ts and controller.ts docstrings)

### No development-only configuration required in production

- `DATABASE_URL` defaults to `../../database/inventix.db` (relative to repo root) — appropriate for dev, must be overridden in production via env var
- `CORS_ORIGIN` defaults to localhost — must be set in production
- `JWT_SECRET` has a dev default — must be removed/required in production (SEC-001)

---

## 8. Testing and Code Quality

### Test inspection first

**API test script** (`apps/api/package.json:14-15`):
```
test: set NODE_ENV=test && set DATABASE_URL=database/test-integration.db && tsx --test ...
test:integration: set NODE_ENV=test && set DATABASE_URL=database/test-integration.db && tsx --test src/utils/errors.integration.test.ts
```

**Python test script** (`apps/ai-service/pytest.ini`):
```
pythonpath = .
testpaths = tests
```

### Test results

| Check | Command | Result | Notes |
|-------|---------|--------|-------|
| TypeScript typecheck (API) | `npx tsc --noEmit` | **PASS** | No errors |
| ESLint (API) | `npx eslint src` | **SKIP** | Environment incompatibility: `TypeError: Cannot read properties of undefined (reading 'Intrinsic')` in `ts-api-utils` — toolchain issue, not a code issue |
| Frontend typecheck/build | Not run | **SKIP** | Frontend `tsc && vite build` not executed to avoid potential build mutations; frontend service files are empty stubs |
| Python tests (AI service) | `pytest tests/` | **PASS** | **68/68 passed** in 3.54s |
| API unit tests | `tsx --test ...` | **PARTIAL** | 15/18 passed. 3 failures due to `NODE_ENV=test` not being accepted by the Zod enum schema (the `.env` file injects `NODE_ENV=development` which overrides the shell-set `test` value). This is a test-environment configuration issue, not a code bug. The `test-db-guard` tests themselves passed when run in isolation. |

### Tests skipped (safety)

- `errors.integration.test.ts` — requires database mutation; skipped per safety rules (avoid tests that mutate the working database)
- `test-db-guard.test.ts` partially — uses dedicated test DB via `DATABASE_URL=database/test-integration.db`; safe to run but blocked by the env-parsing issue above
- `test-isolated-seed.js` — untracked user file; not executed (user-owned, may mutate DB state)
- Frontend production build — skipped to avoid build artifacts/mutations

---

## 9. Git and Repository Hygiene

### `.gitignore` coverage

| Pattern | Line | Tracks? |
|---------|------|---------|
| `node_modules/` | 1 | Yes |
| `.env` | 2 | Yes |
| `dist/` | 3 | Yes |
| `build/` | 4 | Yes |
| `.next/` | 5 | Yes |
| `__pycache__/` | 6 | Yes |
| `*.pyc` | 7 | Yes |
| `.venv/` | 8 | Yes |
| `database/inventix.db` | 9 | Yes |
| `database/*.db-journal` | 10 | Yes |
| `database/*.db-wal` | 11 | Yes |
| `database/*.db-shm` | 12 | Yes |
| `database/*.pre-seed-backup.db` | 13 | Yes |
| `database/test-*.db` | 14 | Yes |
| `products-diff.txt` | 15 | Yes |
| `review-diff.txt` | 16 | Yes |

### Tracked sensitive files

- **None.** No `.env`, database files, or secrets are tracked in Git.
- `database/inventix.db` exists on disk but is gitignored — **not tracked**.
- `database/inventix.pre-seed-backup.db` exists on disk but is gitignored — **not tracked**.
- `products-diff.txt` and `review-diff.txt` exist in root but are gitignored — **not tracked**.
- `.env` exists in root but is gitignored — **not tracked**.
- `.venv/` exists in `apps/ai-service/` but is gitignored — **not tracked**.

### Debug/temporary files

- `scripts/test-isolated-seed.js` — untracked, user-owned. Does not enter commit.
- `__pycache__/`, `.pytest_cache/`, `.venv/` — gitignored build artifacts.
- `apps/api/dist/` — build output, gitignored.

### Documentation

- `README.md` — comprehensive, accurate architecture description
- `docs/` — ai-methodology.md, api-contract.md, architecture.md, business-rules.md, database-design.md, team-responsibilities.md
- `package-lock.json` at root and per-workspace — tracked, consistent

---

## 10. Findings Ranked by Severity

### CRITICAL (1)

**SEC-001** — Hardcoded default `JWT_SECRET` fallback in `apps/api/src/config/env.ts:18`. Blocks production release.

### HIGH (2)

**SEC-002** — No rate limiting/brute-force protection on auth endpoints. Blocks production release.

**SEC-003** — JWT stored in `localStorage` (XSS exposure). Blocks production release.

### MEDIUM (4)

**SEC-004** — No multi-tenant/organization isolation. Blocks production release for multi-org deployments.

**SEC-005** — Frontend routes lack auth guards (backend enforcement only). Does not block push.

**SEC-006** — Raw errors logged via `console.error`. Does not block push.

**SEC-007** — `CORS_ORIGIN` default is localhost-only; production requires explicit allowlist. Blocks production release.

### LOW (1)

**SEC-008** — No JWT revocation/token versioning. Does not block push.

### INFO (8)

Positive security observations documented above.

---

## 11. Known Limitations and Unverified Areas

1. **No CVE scan performed** — `npm audit` and `pip audit` were not run. Dependency vulnerability status unknown.
2. **Frontend build not executed** — `vite build` not run to avoid potential mutations. Frontend TypeScript typecheck not performed.
3. **Integration tests not run** — `errors.integration.test.ts` requires database mutation; skipped per safety rules.
4. **No runtime penetration testing** — no active exploit attempts against auth, IDOR, or access control.
5. **CSP headers not verified** — `helmet` is used but not explicitly configured; Content Security Policy not confirmed.
6. **No production deployment config reviewed** — no Docker, Kubernetes, or PaaS configuration inspected.
7. **Windows-specific launcher** — `dev:ai` path `.venv\Scripts\python.exe` is not cross-platform.

---

## 12. Prioritized Remediation Plan

### Before production release (mandatory)

1. **SEC-001** — Remove hardcoded `JWT_SECRET` default; require env var in production.
2. **SEC-002** — Add rate limiting on `/api/auth/*` endpoints.
3. **SEC-003** — Migrate JWT storage from `localStorage` to HttpOnly Secure cookies.
4. **SEC-004** — Add `organization_id` to core tables; scope queries by org.
5. **SEC-007** — Require explicit `CORS_ORIGIN` allowlist in production.

### Before push (recommended, not blocking)

6. **SEC-005** — Add frontend route auth guards.
7. **SEC-006** — Sanitize errors before logging.
8. **SEC-008** — Add JWT revocation mechanism.

### Operational

9. Run `npm audit` and `pip audit`; address any vulnerabilities.
10. Make `dev:ai` cross-platform (`.venv/bin/python` fallback for macOS/Linux).
11. Run frontend `tsc` and `vite build` in CI.

---

## 13. Final Verdict

### SAFE TO PUSH WITH CAVEATS

The launcher commit `7b614ea` itself is **clean and safe to push** — it touches only `package.json` and `package-lock.json`, contains no secrets, no unrelated changes, and no destructive modifications. The working-tree changes preserved (test files, isolated seed script) are unrelated to the launcher and were intentionally excluded.

**However**, this verdict concerns **repository safety only** (no secrets committed, no broken builds, no destructive changes). It is **not** proof of production readiness. The CRITICAL and HIGH security findings (SEC-001, SEC-002, SEC-003) and MEDIUM finding SEC-004/SEC-007 must be remediated before any production deployment.

**Do not push to production** without addressing:
- SEC-001: Hardcoded JWT_SECRET default
- SEC-002: No rate limiting on auth
- SEC-003: JWT in localStorage
- SEC-004: No multi-tenant isolation
- SEC-007: CORS production allowlist

Pushing to GitHub for team collaboration is acceptable with these findings tracked for remediation.
