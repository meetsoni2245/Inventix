# Task 12 AI Architecture Audit

## Scope and basis

Read-only repository inspection preceded the Task 12 implementation. The audit followed the AI FastAPI routes through schemas, data preparation, forecasting, stockout/replenishment services, retail benchmarks, API-side AI integration, and tests. The working branch is `feature/ai-task-12-production-readiness`. The existing untracked forecasting backup and `test_backups/` were preserved.

## Execution paths

- Sales processing: `/sales/process` → `ProcessSalesRequest` → `process_sales_records` → normalized response.
- Forecasting: `/forecast` and `/forecast/generate` → raw sales profiling/preparation or a validated prepared dataset → trusted observation evidence filter → baseline forecasting → advanced walk-forward selection → response and fallback telemetry.
- Stockout: `/stockout` and `/stockout/detect` → dataset preparation → stock evidence normalization → conservative stockout analysis.
- Replenishment: `/replenishment` and `/replenishment/recommend` → stockout-aware forecast and recommendation service. Current normal service path deliberately produces insufficient-evidence results; it does not create an actionable positive order.
- Offline evaluation: `benchmarks.retail_evaluation_pipeline.evaluate_qualified_retail_models` qualifies rows, tunes on chronological tuning data, selects, evaluates the frozen holdout, bootstraps paired product results, and evaluates acceptance gates. Task 12 adds a non-production JSON CLI around this path.

Organization scoping is performed in the inspected API-side database query path; the AI service authenticates organization context using its existing signed-token middleware. No auth or backend/database code was changed.

## Original finding verification matrix

| ID | Result | Evidence and disposition |
|---|---|---|
| F1 | Confirmed; blocked | API forecast payload has no completeness evidence. Without `observationEvidence`, the AI route excludes sales days. A raw-sales request therefore cannot establish complete demand history and returns insufficient history. No source evidence or API contract was fabricated. |
| F2 | Confirmed; fixed | Walk-forward evaluation previously substituted `0.0` for an absent date prediction. Default evaluation now requires unique predictions covering the entire validation window; a missing, partial, duplicate, or out-of-window prediction fails the candidate. Explicit model-produced zero predictions remain valid. |
| F3 | Confirmed; fixed within existing storage bounds | Sales normalization previously cast values through float. Values are now parsed exactly and accepted only within signed PostgreSQL `integer` range already used by the backend schema; larger values are rejected. No schema change was made. |
| F4 | Confirmed; fixed with explicit empty-evidence semantics | Prepared dataset schemas validate dates, uniqueness/order, counts, totals, bounds, inclusive span, gap dates and unique product identities. For non-empty qualified series, all derived bounds/counts/totals/gaps are recomputed. When every source row is excluded, the source span and known gap list remain for audit, while observation count/total become zero and downstream status stays insufficient. |
| F5 | Confirmed; fixed | Semantic input integer fields now use strict integer validation, rejecting booleans while preserving JSON integer inputs. |
| F6 | Confirmed; fixed | Sales, stockout, and replenishment routes now enforce explicit record/product/history workload limits. Forecast already had equivalent caps. The application-wide body-size middleware remains in place. |
| F7 | Confirmed; externally blocked | Replenishment's normal path cannot produce an evidence-backed ready forecast/recommendation. Fresh inventory and complete daily demand evidence are not available through the current integration. Fail-closed behavior is preserved; no positive order is manufactured. |
| F8 | Confirmed; fixed | Seasonal-naive, exponential-smoothing/Holt, random forest, and baseline forecast generation no longer replace non-finite fitted values or predictions with zero. Invalid values raise controlled model errors for existing failure/fallback handling. |
| F9 | Confirmed; fixed | Stock event/snapshot normalization silently skipped malformed records. It now raises controlled `ValueError`; legitimate duplicate event IDs continue to be deduplicated. |
| F10 | Confirmed; fixed | The integrated retail pipeline had test-only call sites. A documented offline module CLI now consumes explicit evidence JSON and writes a finite JSON report with exclusive file creation. |

## Findings requiring external evidence

The current API/database integration does not send a trustworthy daily completeness, availability, and censoring record. A proposed evidence shape is the existing AI schema's product/date plus `unitsSold`, `completeness`, `availability`, and `demandCensoring` fields. The backend/data owner must establish the authoritative source and provenance before wiring it into a customer path.

The current integration also does not prove inventory freshness or historical on-hand availability. A future request must carry a trusted, timestamped inventory snapshot and a completeness/availability contract. Backend/database owners must confirm source semantics. No API contract or schema changes were made.

## Limitations

The historical 699-pass suite result is user-provided baseline only. Task 12 verification results are recorded in `TASK_12_FINAL_REPORT.md`. The configured container target is Python 3.11, while the only available local `py` runtime is Python 3.15; compatibility on the deployment interpreter is not established.
