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
             │   SQLite   │  │   Drizzle   │  │ AI Service  │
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

SQLite

Drizzle ORM

better-sqlite3

Drizzle Kit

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

Inventix currently uses SQLite with Drizzle ORM and better-sqlite3.

Runtime database:

database/inventix.db

Current tables:

users

organizations

organization_memberships

locations

organization_audit_events

products

inventory

sales

stock_events

suppliers

purchase_orders

returns

forecasts

replenishments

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

SQLite database

Drizzle ORM

Database migrations

JWT authentication

User management

Product management

Inventory management

Sales management

Stock-event tracking

Supplier management

Purchase-order CRUD

Returns management

Forecast CRUD

Replenishment CRUD

Input validation

Centralized error handling

Code-quality tooling

In Progress / Planned

Purchase-order inventory receiving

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

Inventix provides a complete containerized stack using Docker and Docker Compose with three services:

1. **Frontend (`web`)**: Vite + React static SPA served by Nginx with reverse proxy to `/api` and `/health`, and SPA history fallback.
2. **API (`api`)**: Express Node.js application running compiled TypeScript with native `better-sqlite3` and persistent SQLite volume mount.
3. **AI Service (`ai-service`)**: Python 3.11 FastAPI service running on Uvicorn.

### Prerequisites

- Docker Engine 24+ and Docker Compose v2+
- Existing SQLite database in `database/inventix.db`

### 1. Configuration

Create or configure your environment file (`.env` in the repository root):

```bash
cp .env.example .env
```

Ensure `JWT_SECRET` is set to a secure, random string with at least 32 characters in production:

```env
JWT_SECRET=your-secure-random-32-character-secret-minimum
PORT=3000
WEB_PORT=80
CORS_ORIGIN=http://localhost
DATABASE_URL=/app/database/inventix.db
AI_SERVICE_URL=http://ai-service:8000
```

### AI request safeguards

AI routes authenticate the caller and validate active organization membership before applying
usage policy. The provisional defaults are a 60-second window, 30 requests per authenticated
user per organization, 120 requests per organization, four concurrent AI calls per organization,
and a 30-second upstream timeout. Configure the corresponding `AI_*` variables in `.env`.
The counters and concurrency slots are in-memory, per API process, and reset on restart; they do
not coordinate multiple API replicas.

The FastAPI service currently contains its business endpoints behind a containment middleware that
returns `503` until that service has its own authentication and tenant-authorization boundary.
The safeguards above limit API-side attempts; they do not mean that a production AI inference path
is enabled.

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

Docker Compose checks the health of `ai-service` before starting `api`, and checks the health of `api` before launching `web`.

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

The test command uses the dedicated `database/test-integration.db` path. It is not a production
readiness or security-audit result; the in-memory rate limits and AI concurrency slots also require
deployment review if the API is scaled beyond one process.

### 6. Stopping the Stack

To shut down containers gracefully while keeping all database files intact:

```bash
docker compose down
```

### 7. Database Persistence & Backup

The SQLite database is mounted from `./database` on the host to `/app/database` inside the container.

To create a safe backup while the stack is active:

```bash
# On Linux / macOS:
cp database/inventix.db database/inventix.db.backup-$(date +%Y%m%d%H%M%S)

# On Windows PowerShell:
Copy-Item database/inventix.db "database/inventix.db.backup-$((Get-Date).ToString('yyyyMMdd-HHmmss'))"
```

### Troubleshooting

- **API fails with `JWT_SECRET must be configured with at least 32 characters in production`**: Verify `JWT_SECRET` in `.env` is at least 32 characters long.
- **Port 80 already in use**: Set `WEB_PORT=8080` in `.env` and restart with `docker compose up -d`.
- **Database permission issues**: The container runs under non-root `node` (UID 1000). Ensure host directory `./database` permits read/write access.

---

Project Status

Inventix is under active development. The backend transactional foundation is implemented, while frontend integration, AI forecasting, replenishment intelligence, and several end-to-end workflows continue to be developed.
