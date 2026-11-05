# API Contract Specification

## Current implementation status (2026-11-04)

The Express API is mounted below `/api`; `/health` is outside that prefix. Route schemas in
`apps/api/src/modules/*/schema.ts` are the authoritative request-validation source. This document
records the currently implemented boundary behavior and is not an OpenAPI specification.

### Authentication and organization context

- `POST /api/auth/register` and `POST /api/auth/login` are public. Registration creates a
  `user` role account; in production it is inactive until separately activated. Login accepts only
  active accounts and returns an HS256 JWT with an expiry controlled by `JWT_EXPIRES_IN` (default
  `8h`). Tokens without an `exp` claim are rejected.
- Login is limited to 5 requests and registration to 10 requests per client key in a 15-minute
  in-memory window. The limiter is process-local and resets on restart; it is not a distributed
  brute-force control.
- Protected routes require `Authorization: Bearer <token>`. Authentication re-reads the user and
  rejects inactive accounts and unknown roles.
- The tenant-aware product, inventory, supplier, purchase-order, sales, and AI routes use
  `X-Organization-Id` as a selector, then verify an active membership server-side. A missing
  selector returns `400`; an unauthorized or unknown organization context returns `404`.
  Client-supplied organization headers are not themselves authority.

### AI routes

`POST /api/ai/forecast/:productId`, `/stockout/:productId`, and
`/replenishment/:productId` require both API authentication and validated organization context.
They load product-related data through organization-scoped repositories before making an upstream
request. AI request budgets are configurable with `AI_RATE_LIMIT_WINDOW_MS`,
`AI_USER_REQUESTS_PER_WINDOW`, and `AI_ORGANIZATION_REQUESTS_PER_WINDOW`; default values are a
60-second window, 30 requests per authenticated user per organization, and 120 requests per
organization. `AI_ORGANIZATION_CONCURRENT_REQUESTS` defaults to 4.

These counters and slots are in memory for one API process only. They are not shared by multiple
replicas and should not be represented as a distributed quota. Upstream calls use an
`AbortController`; a timeout (`AI_REQUEST_TIMEOUT_MS`, default 30 seconds) is reported as `504`
with a controlled message. The FastAPI business routes are currently intentionally contained by
their own middleware and return `503` until their authentication and tenant authorization boundary
is implemented; successful Express-to-FastAPI business processing is therefore not a deployment
claim.

### Errors

Zod validation failures return `400`; known application errors return their mapped status and
message; unexpected errors return a generic `500` response. Upstream AI validation errors (`400`
or `422`) are mapped to `400`; other upstream failures are mapped to `502`, except timeout as
described above. Callers must not depend on internal error strings as stable API fields.
