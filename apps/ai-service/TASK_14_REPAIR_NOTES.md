# Task 14 AI-service repair notes

## Implemented behavior

- The forecasting API has one `_validate_watermark` implementation. `ENFORCE_WATERMARK` remains disabled by default for legacy compatibility. A missing watermark in legacy mode is reported as unknown completeness. A supplied timestamp must be parseable and timezone-aware in either mode; comparisons normalize timestamps to UTC. A timestamp more than 30 seconds in the future, a later sales timestamp, or `is_final=True` without a watermark is rejected. Strict mode requires both the watermark and explicit finality metadata. `is_final=False` and `is_final=None` never certify finality.
- Watermark and finality values are caller-supplied metadata. The upstream backend remains responsible for authoritative feed completeness, revision handling, and finality guarantees; the AI-service cannot infer those guarantees from a timestamp.
- `DemandForecastResponse` is an explicit Pydantic response schema. Each response receives a distinct internal UUID run ID and an aware UTC generation timestamp, retained through response enrichment. They are excluded from wire serialization to preserve the existing API response contract; exposing them to clients requires an API contract version change. Forecast generation remains separate from walk-forward evaluation.
- Forecast evaluation uses chronological, shared per-product folds. WAPE includes zero-actual observations in absolute error and returns `None` when the total actual demand is zero. Metric inputs reject missing/misaligned or non-finite values and negative demand. Missing actuals remain unknown under the API's `exclude` evaluation policy rather than being zero-imputed.

## Security boundary

The AI-service's `main.py` middleware independently verifies service JWTs on all business router paths, including forecasting. It restricts algorithms to HS256 and validates signature, issuer, audience, expiration, issued-at, required claims, exact subject, token lifetime, and organization claim shape. The `X-Organization-Id` header must exactly match the signed `organization_id`; the returned organization is stored on request state. Missing or invalid configuration fails closed. `/health` remains public. The Express gateway must still protect network access and issue service tokens securely; exposing this service directly does not bypass its middleware, but direct access increases the impact of secret compromise and makes gateway rate/network controls unavailable. Forecasting is currently stateless and does not use organization identity to persist or retrieve data.

## Identity, evaluation, observability, and persistence limits

Each forecasting operation creates its run ID before evaluation and passes it through baseline holdout evaluation, advanced walk-forward candidates and folds, model selection, product forecasts, daily predictions, and the final response. Response enrichment retains that ID. These internal fields are excluded from wire serialization to preserve the current API contract. Identity is in-memory only: there is no persisted foreign key or durable lookup, and no immutable model artifact/version is available to report. A later request receives a new ID; no database overwrite occurs because the AI-service has no forecast persistence contract.

The service emits bounded structured log events for request counts, durations, selected model names, status counts, and failures. These are operational logs, not a monitoring store: no metrics are persisted or reconstructed after restart, and no tenant-level degradation alerting exists. There is no persistent model quality or input drift monitoring implementation in this service. A PostgreSQL schema and ownership contract are required before adding durable run history, tenant-scoped evaluations, or monitoring. Upstream actual-sales completeness and revision identity are also required before evaluation can assert those properties.

## Remaining integration dependencies

- Backend ownership and semantics for watermarks, finality, completeness, and revisions.
- An approved PostgreSQL persistence contract before durable forecast/evaluation history or monitoring.
- An immutable model artifact/version contract if model versions must be auditable.
- Gateway and network configuration must continue to restrict who can reach the AI-service and obtain service JWTs.
