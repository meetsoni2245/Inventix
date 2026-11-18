# Task 11B — Observation Evidence and Missing-Date Behavior

## Status

Implemented in the supplied working snapshot. Python unit and FastAPI HTTP-level tests pass. Express-side tests are added but could not be executed in this Linux environment because the archived `node_modules` contains a Windows-only esbuild binary.

## Contract

`ForecastRequest.observationEvidence` is optional and additive. Each entry contains:

- `productId` and `businessDate` identifying the organization-scoped product/day already selected by the authenticated Express request;
- `completeness`: `complete`, `incomplete`, or `unknown`;
- `availability`: `available`, `partial_availability`, `confirmed_stockout`, or `unknown`;
- `demandCensoring`: `none`, `suspected_stockout`, `confirmed_stockout`, `other`, or `unknown`;
- `unitsSold` (required, non-negative integer) for a trusted daily total.

These are independent dimensions. A complete feed does not imply availability, and availability does not prove completeness. A stockout/censoring classification is not a completeness classification.

Only a record with `completeness=complete`, `availability=available`, `demandCensoring=none`, and an explicit `unitsSold` may certify a daily total, including zero. A provided total must match the aggregated sales rows for an already-observed date. Censored dates are excluded from the prepared demand observations. Incomplete or unknown evidence does not create zero observations. Recorded sales dates without evidence are also excluded from model inputs; the response notes disclose the count of product-days excluded for missing or non-qualifying evidence.

## Compatibility behavior change

The optional field preserves the old request JSON shape. However, behavior intentionally changes for requests that omit evidence or previously relied on `missingDatePolicy=impute_zero`:

- Express always sends `missingDatePolicy=exclude` because it has no trusted daily completeness source.
- FastAPI defaults the policy to `exclude` and enforces `exclude` at the forecast route even if a legacy caller explicitly sends `impute_zero` without evidence.
- Legacy request bodies remain parseable; the old zero-imputation behavior is not retained.
- The forecast response JSON schema is unchanged; its existing `missingDatePolicy` field reports the effective `exclude` policy.

## Current source limitation

The PostgreSQL sales loader supplies transaction rows, not daily feed-completeness records. A transaction on a date does not certify that the day's feed is complete. Express therefore does not synthesize `observationEvidence`; until a trusted source is integrated, missing dates remain gaps and are excluded rather than filled with zero.

## Historical timestamps

This change does not reinterpret historical timestamps, add a business timezone, or alter database timestamp storage. Existing timestamp handling remains as-is; timezone migration is separate work.

## Tenant and database boundaries

No database schema, migration, business workflow, or tenant authorization changes are included. Existing organization-scoped Express queries and FastAPI service authentication remain the trust boundary. Evidence supplied by a future trusted source must be constructed within that boundary, not accepted as user-asserted proof.

## Verification

- AI-service full test suite: 457 passed after the added HTTP-level compatibility test.
- API TypeScript test execution: blocked because the ZIP contains Windows `esbuild` binaries while this execution environment is Linux; the `tsx` runner cannot start. The Express payload unit test and Express route integration test are present but could not be executed here.
- FastAPI HTTP-level request test exercises request parsing, organization-auth middleware, qualification, and unchanged response JSON.
- Full live Express → FastAPI network integration remains unverified in this environment.
