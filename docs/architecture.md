# Architecture Documentation

## Current implementation status (2026-11-04)

Inventix is a monorepo with a React/Vite web application, an Express API, and a FastAPI service.
In Docker Compose, only `web` publishes a host port. Nginx proxies `/api/` and `/health` to the API;
the API and AI service are attached to the Compose `internal-net` without host `ports` mappings.
This is a deployment topology, not a replacement for service authentication or network policy.

The API uses SQLite through Drizzle ORM and `better-sqlite3`. The web-to-API boundary uses bearer
JWTs. The API currently sets Express `trust proxy` to one hop for the Nginx topology. Nginx uses
`$proxy_add_x_forwarded_for`, which appends the connection peer; with installed Express/proxy-addr,
`req.ip` under that setting is the rightmost forwarded address after the trusted socket, not simply
the first header value. No AI quota is keyed from X-Forwarded-For.

Organization membership is verified at request time for the tenant-aware route families. The
organization header selects context only; the server looks up active membership before assigning
`req.organization`. This implementation does not make every historical architecture or migration
decision in `docs/architecture/` complete; those records remain design and governance context.

The API prepares AI payloads from its own data access layer and calls FastAPI with Node's `fetch`.
FastAPI has no direct SQLite access. Its current business-route containment middleware returns
`503` until an independent authentication and tenant-authorization boundary exists. The API's AI
budgets, concurrency slots, and timeout cancellation are per-process safeguards, not a distributed
job, queue, cache, or quota system.
