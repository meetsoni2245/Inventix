# Candidate model computational and quality analysis

## Method

The existing candidates were measured without changing selector rules: Moving Average, Seasonal Naive, Simple Exponential Smoothing, Holt Linear, and Random Forest. The performance microbenchmark uses a 180-day weekly-seasonal synthetic product, serial execution, and separates fit from prediction where the model API permits. Evaluation includes repeated walk-forward folds. Model performance is reported as an example on that synthetic pattern only.

## Measured weekly-seasonal microbenchmark

| Candidate | Fit mean | Prediction mean | Walk-forward evaluation | MAE | WAPE |
|---|---:|---:|---:|---:|---:|
| Moving Average | <0.1 ms | 1.2 ms | 142.0 ms | 4.3265 | 35.35% |
| Seasonal Naive | 43.9 ms | 0.8 ms | 260.0 ms | 0.6667 | 5.45% |
| Simple Exponential Smoothing | 43.0 ms | 0.7 ms | 268.9 ms | 5.5875 | 45.66% |
| Holt Linear | 46.6 ms | 0.8 ms | 258.3 ms | 5.6354 | 46.05% |
| Random Forest | 496.6 ms | 89.9 ms | 2,085 ms | 0.5161 | 4.22% |

The moving average is a constant baseline and has no learned fit. Random Forest was the most computationally expensive candidate in this comparison. Seasonal Naive was materially cheaper and close in error on this generated weekly series. These figures do not establish a generally best model.

## Selection, eligibility, and failures

The quality validation generated 90 product/horizon/repeat cases (10 synthetic patterns × 3 horizons × 3 seeds), with five candidate rows per case. `new_product` yielded six `no_eligible_candidate` selections of 9 cases (all 7- and 14-day horizons); the three 1-day cases selected among eligible candidates. Other pattern/horizon cases selected a model, but the winner varied. Candidate failures are represented in benchmark output by model status and failure fields; no failures were counted as successful metrics.

The weekly-seasonal test favored Random Forest in most cases; sparse and intermittent series often had very large WAPE because the denominator is small. High-volume cases can have larger MAE while modest percentage error. This is why computational expense and forecast error are reported separately.

## Suitability observations

- Moving Average is cheap and provides a useful baseline/fallback, but it cannot learn weekly shape or trends.
- Seasonal Naive is simple and effective when a stable seasonal cycle exists and enough history supports it.
- SES and Holt are moderately priced in these measurements; their performance depends on level/trend stability and evidence length.
- Random Forest can fit nonlinear synthetic patterns, but has the highest fit, prediction, and walk-forward cost here. Its apparent advantages on selected generated patterns should be verified on time-ordered real retail observations before production claims.
- All models require sufficient usable observations; the selector's explicit insufficient-evidence statuses are safer than forcing a champion.

## Limitations

These measurements use controlled synthetic examples and a single host. The quality aggregate does not prove production performance. Model failure frequency can depend on dependency versions, hardware, and data shape; the JSON benchmark artifact records the actual generated run. No model mathematics or ranking rules were changed for this analysis.
