Inventix

Inventory management, forecasting, and replenishment platform.

Overview

Inventix is a monorepo-based inventory management platform designed to manage products, inventory, sales, stock movements, suppliers, purchase orders, returns, forecasting, and replenishment.

The system is organized into three primary applications:

Web App (apps/web): Frontend application

API Service (apps/api): Backend REST API

AI Service (apps/ai-service): AI and forecasting service

Architecture

                         ┌──────────────────────┐
                         │      Web App         │
                         │ React + TypeScript   │
                         │ Vite                │
                         └──────────┬───────────┘
                                    │
                              REST API / JSON
                                    │
                                    ▼
                         ┌──────────────────────┐
                         │     API Service      │
                         │ Node.js + Express    │
                         │ JWT Authentication   │
                         └──────────┬───────────┘
                                    │
                    ┌───────────────┼────────────────┐
                    │               │                │
                    ▼               ▼                ▼
             ┌────────────┐  ┌─────────────┐  ┌─────────────┐
             │ PostgreSQL │  │   Drizzle   │  │ AI Service  │
             │  Database  │  │     ORM     │  │   FastAPI   │
             └────────────┘  └─────────────┘  └─────────────┘
                                                   │
                                                   ▼
                                      Forecasting / ML Processing

## Repository Structure

```text
Inventix/
├── apps/
│   ├── web/
│   ├── api/
│   └── ai-service/
│
├── database/
│   ├── migrations/
│   └── seed/
│
├── packages/
│   ├── config/
│   ├── shared-types/
│   └── validation/
│
├── scripts/
│   ├── generate-sales-data.py
│   ├── reset-database.ts
│   └── seed-demo-data.ts
│
├── docs/
│   ├── ai-methodology.md
│   ├── api-contract.md
│   ├── architecture.md
│   ├── business-rules.md
│   ├── database-design.md
│   └── team-responsibilities.md
│
├── README.md
└── package.json
```

Technology Stack

Frontend

React

TypeScript

Vite

Backend

Node.js

Express.js

TypeScript

JWT

Zod

bcryptjs

Database

PostgreSQL 16 (API runtime)

Drizzle ORM

Drizzle Kit

SQLite / better-sqlite3 (legacy scripts and tests only)

AI / Data Science

Python

FastAPI

Pandas

NumPy

scikit-learn

Development Tools

Git

GitHub

Postman

ESLint

Prettier

Core Modules

Authentication

Users

Products

Inventory

Sales

Stock Events

Suppliers

Purchase Orders

Returns

Forecasts

Replenishments

Backend API

Backend location:

apps/api/

API base path:

/api

Routes:

/api/auth
/api/users
/api/products
/api/inventory
/api/sales
/api/stock-events
/api/suppliers
/api/purchase-orders
/api/returns
/api/forecasts
/api/replenishments

Health endpoint:

/health

The backend follows a modular structure using routes, controllers, services, repositories, and validation schemas.

Authentication

Inventix uses JWT-based authentication.

Passwords are hashed using bcrypt. Protected business routes require:

Authorization: Bearer <token>

Database

The API runtime uses PostgreSQL 16 through Drizzle ORM. The authoritative PostgreSQL schema is
`apps/api/src/db/schema.pg.ts`; checked-in migrations live in `apps/api/drizzle/pg/` and are
applied under an advisory lock before the API starts listening. The runtime connection is
provided by `DATABASE_URL`.

The current PostgreSQL migrations create these 19 tables:

- `users`
- `organizations`
- `organization_memberships`
- `locations`
- `organization_audit_events`
- `products`
- `inventory`
- `suppliers`
- `purchase_orders`
- `purchase_order_items`
- `purchase_order_receipts`
- `purchase_order_receipt_items`
- `sale_transactions`
- `sale_items`
- `sale_idempotency_keys`
- `returns`
- `stock_events`
- `forecasts`
- `replenishments`

The older SQLite schema (`apps/api/src/db/schema.ts`), `better-sqlite3`, SQLite migration/import
utilities, and local SQLite database files are retained for legacy scripts, migration work, and
the existing SQLite test suite. They are not the API runtime database and the API does not fall
back to SQLite.

Core Workflows

Sales

Create Sale
↓
Validate Input
↓
Find Product
↓
Find Inventory
↓
Check Available Stock
↓
Calculate Total
↓
Decrease Inventory
↓
Create SALE Stock Event
↓
Create Sale Record

Sales and inventory changes are handled in a database transaction.

Returns

Create Return
↓
Validate Input
↓
Find Product
↓
Find Inventory
↓
Increase Inventory
↓
Create RETURN Stock Event
↓
Create Return Record

Return inventory changes and return creation are handled in a database transaction.

Forecasting and Replenishment

Historical Sales
↓
Forecast
↓
Demand Prediction
↓
Replenishment Recommendation
↓
Purchase Order
↓
Inventory

Team Responsibilities

Madara

Backend, database, and system integration.

PB

Frontend development.

Zogeke

AI and machine-learning functionality.

Current Development Status

Implemented

API architecture

Express backend

TypeScript configuration

PostgreSQL database (API runtime)

Drizzle ORM

PostgreSQL database migrations

JWT authentication

User management

Product management

Inventory management

Sales management

Stock-event tracking

Supplier management

Purchase-order legacy SQLite CRUD (PostgreSQL routes pending)

Returns management

Forecast CRUD

Replenishment CRUD

Input validation

Centralized error handling

Code-quality tooling

In Progress / Planned

PostgreSQL purchase-order routes and inventory receiving

Forecasting pipeline integration

Replenishment recommendation engine

AI/API integration

Frontend/API integration

Automated end-to-end testing

Production configuration

Development

Install dependencies:

npm install

Prepare the AI service once on Windows PowerShell:

```powershell
py -m venv apps/ai-service/.venv
apps/ai-service/.venv/Scripts/python.exe -m pip install -r apps/ai-service/requirements.txt
```

Start all three development services from the repository root:

```powershell
npm.cmd run dev:all
```

The API uses its configured `DATABASE_URL`; when it is unset, it uses the existing development database path.

Run the API:

npm run dev --prefix apps/api

Type-check:

npm run typecheck --prefix apps/api

Format:

npm run format --prefix apps/api

Lint:

npm run lint --prefix apps/api

Development Principles

Keep business logic in services.

Keep database access in repositories.

Validate external input at the API boundary.

Never trust client-provided financial calculations.

Use transactions for multi-step inventory operations.

Keep authentication separate from business logic.

Keep AI processing separate from the main API.

Keep frontend and backend responsibilities separated.

Prefer explicit business rules over implicit behavior.

## Production Docker Deployment

Inventix runs a containerized web, API, AI service, and PostgreSQL database stack:

1. **Frontend (`web`)**: Vite + React static SPA served by Nginx with reverse proxy to `/api` and `/health`, and SPA history fallback.
2. **API (`api`)**: Express Node.js application using PostgreSQL and Drizzle migrations.
3. **AI Service (`ai-service`)**: Python 3.11 FastAPI service running on Uvicorn.
4. **Database (`postgres`)**: PostgreSQL 16 with a persistent named volume.

### Prerequisites

- Docker Engine 24+ and Docker Compose v2+
- PostgreSQL environment values and the dedicated AI secret file (see the PostgreSQL Docker Demonstration section below).

### 1. Configuration

Create or configure your environment file (`.env` in the repository root):

```bash
if [ ! -f .env ]; then cp .env.example .env; fi
```

Ensure `JWT_SECRET` is set to a secure, random string with at least 32 characters in production:

```env
JWT_SECRET=your-secure-random-32-character-secret-minimum
PORT=3000
WEB_PORT=80
CORS_ORIGIN=http://localhost
AI_SERVICE_URL=http://ai-service:8000
```

### AI request safeguards

AI routes authenticate the caller and validate active organization membership before applying
usage policy. The provisional defaults are a 60-second window, 30 requests per authenticated
user per organization, 120 requests per organization, four concurrent AI calls per organization,
and a 30-second upstream timeout. Configure the corresponding `AI_*` variables in `.env`.
The counters and concurrency slots are in-memory, per API process, and reset on restart; they do
not coordinate multiple API replicas.

The FastAPI service verifies a dedicated short-lived service JWT and organization header
before handling forecast, stockout, and replenishment inference requests. The Express API
loads the selected organization's sales, inventory, and stock events from its configured
database and sends that bounded context to the AI service. In-memory usage limits reset
on API restart and do not coordinate multiple replicas.

### 2. Building Images

Build all service containers using Docker Compose:

```bash
docker compose build
```

### 3. Starting the Services

Start the full stack in detached mode:

```bash
docker compose up -d
```

Docker Compose waits for healthy PostgreSQL and AI services before starting the API, then waits for API health before launching the web frontend. The API applies migrations before it listens.

### 4. Viewing Logs and Checking Health

Check container status and health:

```bash
docker compose ps
```

Follow logs for all services or an individual service:

```bash
docker compose logs -f
docker compose logs -f api
docker compose logs -f ai-service
docker compose logs -f web
```

### 5. Verification

The API test command is Windows `cmd.exe` syntax as currently defined in
`apps/api/package.json`:

```bash
npm run typecheck --prefix apps/api
npm test --prefix apps/api
```

The default test command uses the dedicated SQLite `database/test-integration.db` path for the
legacy SQLite-backed suite. Real PostgreSQL integration tests run separately against a dedicated
`inventix_test` database and restricted `inventix_test_user` role. Configure
`INVENTIX_TEST_DATABASE_URL`, then run:

```powershell
npm run test:pg --workspace=apps/api
```

See `docs/testing/postgres-integration-tests.md` for database setup and safety requirements. Neither
test command is a production-readiness or security-audit result; the in-memory rate limits and AI
concurrency slots also require deployment review if the API is scaled beyond one process.

### 6. Stopping the Stack

To shut down containers gracefully while keeping all database files intact:

```bash
docker compose down
```

### 7. Database Persistence & Backup

PostgreSQL data is stored in the `postgres-data` named volume. Back up the database with `pg_dump` from the running PostgreSQL container.

To create a safe backup while the stack is active:

```bash
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > inventix-backup.sql
```

### Troubleshooting

- **API fails with `JWT_SECRET must be configured with at least 32 characters in production`**: Verify `JWT_SECRET` in `.env` is at least 32 characters long.
- **Port 80 already in use**: Set `WEB_PORT=8080` in `.env` and restart with `docker compose up -d`.
- **Database startup or migration failures**: Check `docker compose logs postgres api` and verify PostgreSQL environment values.

---

Project Status

## PostgreSQL Docker Demonstration

Docker Compose uses PostgreSQL 16 as the API's only database. Its data lives in the
`postgres-data` named volume. Before accepting traffic, the API takes a PostgreSQL
advisory lock and applies the checked-in Drizzle migration. A migration error prevents
the API from listening, and the web container waits for API health.

1. Create `.env` from `.env.example` only if `.env` does not already exist. If it does,
   merge the required PostgreSQL keys into it without overwriting existing values.
   Replace `JWT_SECRET` and `POSTGRES_PASSWORD` with random values, and create the
   dedicated AI service secret file. Keep both private; `.env` and `secrets/` are
   gitignored.

   ```bash
   if [ ! -f .env ]; then cp .env.example .env; fi
   mkdir -p secrets
   openssl rand -hex 32
   if [ ! -f secrets/ai-service-jwt-secret ]; then openssl rand -hex 32 > secrets/ai-service-jwt-secret; fi
   ```

   Put the first generated value in `.env` as `JWT_SECRET` and use the second as
   `POSTGRES_PASSWORD`. Hex values avoid URL-encoding issues in the Compose connection
   URL. Set a distinct AI service secret.

2. Optionally set `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` in `.env`.
   On first startup the API creates that active administrator only if the email is
   unused. Restarts never reset an existing account. Sign in and use organization
   onboarding, then clear both bootstrap values.

3. Start the demo with `docker compose up --build` and open `http://localhost` (or the
   configured `WEB_PORT`). `/api` and `/health` are proxied by the web container.
   PostgreSQL is not published on a host port. `docker compose down` preserves data;
   `docker compose down -v` deletes the database volume.

PostgreSQL routes currently support authentication, admin-only organization onboarding,
users, products (including barcode lookup), suppliers, inventory adjustments, stock event
history/adjustments, transactional sales checkout, saved forecast records, low-stock
replenishment suggestions/requests, return approval and receipt/restocking workflows,
and AI inference through the authenticated FastAPI service. Purchase orders are not yet
implemented in the PostgreSQL router and return 503. SQLite implementations remain for
legacy tests and scripts; the API server requires PostgreSQL and does not fall back to
SQLite. The browser
scanner uses the existing ZXing dependencies and PostgreSQL product barcode lookup.
Checkout accepts an optional `Idempotency-Key`; the web POS keeps the key for a retry
until it receives a successful receipt. Reusing a key with a different cart is rejected.
AI service DNS and its dedicated HMAC secret are configured internally. Forecast
inference and AI replenishment recommendations are advisory and do not persist forecasts
or mutate purchase orders.

Inventix is under active development. The PostgreSQL demo supports core inventory, sales,
returns, forecasting, replenishment recommendations, and AI inference; purchase orders
and full container-level end-to-end verification remain incomplete.
