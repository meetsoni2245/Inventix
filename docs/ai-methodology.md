# AI & ML Methodology

## Current implementation status (2026-11-04)

The Express API constructs forecasting, stockout, and replenishment payloads from organization-
scoped product, sales, stock-event, and inventory reads. It sends those payloads to the Python
service through `AI_SERVICE_URL`; FastAPI does not directly query the Inventix SQLite database.
Recommendations are advisory: the AI route handlers do not persist inventory or purchase-order
changes.

The API has bounded request safeguards before upstream work: configurable per-user-per-
organization and organization-wide request budgets, plus an organization concurrency cap. These
are in-memory, single-process controls. They reset on restart and do not coordinate a scaled API
deployment. Calls use AbortController cancellation and the configured `AI_REQUEST_TIMEOUT_MS`; an
upstream timeout is exposed as a controlled `504` response.

The current FastAPI application deliberately returns `503` for its business routers until it has
its own authentication and tenant-authorization boundary. Thus the repository contains AI payload
schemas and services, but it does not demonstrate an enabled production AI inference path. Model
quality, training-data governance, retention, and deletion policy are not established by the
implementation reviewed here.
