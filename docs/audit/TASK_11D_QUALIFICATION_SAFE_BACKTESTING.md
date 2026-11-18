# Task 11D — Qualification-Safe Retail Backtesting

## Offline input and qualification

The benchmark adapter accepts `QualifiedDailyRecord` instances or mappings containing `product_key`, `business_date`, `units_sold`, `observation_completeness`, `availability_status`, `demand_censoring_status`, and `demand_eligible`. Required evidence must be explicitly supplied. Completeness must be `complete`, availability `available`, censoring `none`, and the eligibility flag must agree with those states. Dates must parse as ISO dates and quantities must be finite, non-negative integers because Task 9's `DemandObservation` schema is integer-valued. Fractional quantities are rejected rather than rounded.

Task 11C qualification remains the source of record validity and evidence summaries. Unknown lifecycle or assortment is not promoted to positive evidence; it does not negate otherwise valid daily evidence. Explicit qualified zero rows remain valid observed zeros. No row or missing calendar date is imputed as zero.

## Duplicate and missing-date behavior

Before Task 11C qualification, every repeated product/date group is excluded in full, including identical-valued rows. The adapter reports the group and row counts using aggregate counts only. It does not keep a first row. Valid qualified rows are passed to the existing Task 9 engine with `missing_date_policy="exclude"` and calendar bounds from raw parseable dates. Unqualified dates within those bounds remain NaN and cannot enter model targets or metrics.

## Holdout and prediction behavior

The Task 9 chronological tuning/holdout split and first 1, 7, or 14 holdout-day scoring are preserved. Tuning preprocessing, candidate evaluation, and model selection use tuning data only. Holdout winner information is descriptive and is absent when no candidate has usable evaluated metrics. Holdout rows with unknown or unqualified actuals are excluded and counted separately. Eligible dates that a candidate could not score are reported as candidate-unscored, not evidence-excluded. A holdout with no eligible actuals produces an insufficient-observations result with null metrics. Candidate predictions must exist for every scored date and be finite and non-negative; omissions do not become zero on the Task 11D path. Shared evaluation callers retain their prior default prediction policy unless they explicitly request complete-prediction validation.

## Privacy and accounting

Source product identifiers are sorted within the frozen run and replaced with deterministic `product_0001`-style aliases before Task 11C qualification and Task 9 selector inputs. The source mapping remains local and is not serialized. Results, explanations, and benchmark errors use aliases or static reason text.

The report distinguishes raw rows, rows sent to qualification, duplicate groups/rows, structural invalidity, qualification-retained/excluded rows, demand-qualified and unqualified rows. Processor-retained and prepared-sale counts are `null` because this benchmark path does not receive those downstream counts. Holdout accounting separates eligible, censored, evidence-excluded, and candidate-unscored dates.

## Limits

This integration validates the offline contract and evaluation mechanics; it does not establish real-retail forecast accuracy. No representative retail dataset has been confirmed by this implementation. Task 9's integer quantity schema means fractional sales require a separately approved contract change. Existing protocol thresholds and holdout design are unchanged.

Focused regression coverage is in `tests/test_retail_qualified_backtest.py`; existing Task 9 backtest, qualification, profiling, aggregator, statistical validation, and acceptance-gate suites remain the compatibility checks. The full AI-service suite was run for this implementation. No database, Express, authentication, or public response contract changes are part of Task 11D.
