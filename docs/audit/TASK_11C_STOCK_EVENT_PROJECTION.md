# Task 11C stock-event request-size limitation

## Current behavior

`apps/api/src/modules/ai/postgres.ts` selects every stock event for the requested
organization and product. It projects only `id`, `productId`, `eventType`,
`quantity`, and `createdAt`, but has no row bound or aggregation. Express therefore
loads and serializes the complete event history before the AI service can apply
its request-body guard. No events are silently truncated.

The AI service retains the existing 16 MiB business-request body limit in
`apps/ai-service/app/main.py`. A recorded synthetic measurement with 100,000
sales and 100,000 minimal stock-event rows serialized to 40,900,057 bytes. The
FastAPI body limit rejects a request of that size; the request is not partially
accepted. Express has already loaded the queried rows and assembled the request
before this rejection.

## Smallest bounded projection proposal

Aggregate the organization/product-scoped event query by the database-constrained
`eventType`, returning at most four aggregate rows with:

- `eventType`
- `eventCount`
- `quantityTotal`
- `firstEventAt`
- `lastEventAt`

This keeps event data bounded by the four allowed event types and preserves
partial movement volume and time-span signals. It cannot show event ordering,
per-day movements, or repeated event IDs, and it must never be used to infer
historical availability or observation completeness. The existing event-level
payload cannot be silently replaced with these aggregates without agreeing on
those semantic losses and updating the internal Express-to-FastAPI request
contract and AI profiler.

No query or contract change is made by this correction. Approval is required
before implementing the aggregate projection. The 16 MiB FastAPI limit and its
413 behavior remain unchanged. Sales-only requests can also reach that existing
body limit independently of stock events.
