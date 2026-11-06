# AI forecasting observability

## Implementation

Forecast completion and oversized rejection events use the existing Python logging framework through the bounded `inventix.ai.forecasting` logger. Logging is best-effort: a logging-handler exception is swallowed so it cannot fail a forecast. No service JWT, secret, organization identifier, sales payload, product identifier, or forecast values are emitted. Labels are fixed event names, bounded model names, bounded selection statuses, and numeric counts/duration.

## Events and field meanings

| Event | Fields | Meaning |
|---|---|---|
| `forecast.completed` | duration_ms, product_count, model_counts, selection_status_counts, fallback_count, insufficient_evidence_count, candidate_failure_count, evaluation_failure_count, advanced_error_count, invalid_forecast_output_count | Completed forecast request volume and bounded outcome summaries. Counts are per request; there is no organization label. |
| `forecast.rejected_oversized` | reason, observed_count, configured_limit | Request admission rejection due to a configured count bound. The reason is a fixed code, not user text. |

The event names are application logs, not a metrics endpoint or durable counter store. Operators can aggregate them into counters/histograms in the existing log platform. Use duration as a histogram, product_count as a distribution, and model/status/fallback/error fields as bounded counters. Do not use tenant IDs or product IDs as labels.

## Privacy and failure isolation

The tests verify emitted events contain no synthetic product names, dates/sales data, organization identifiers, or token-like secret material, and that logging failures do not affect results. The middleware/security implementation was not changed for this workstream. No public metrics endpoint was added.

## Operational caveat

Log aggregation is not yet a service-level monitoring deployment. Configure alerting on sustained fallback/error rates and latency in the deployment's existing logging platform after traffic baselines exist; synthetic benchmark values are not alert thresholds.
