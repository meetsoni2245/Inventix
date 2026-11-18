"""Demand forecasting FastAPI routes."""

import logging
import math
import os
from datetime import datetime, timezone, timedelta
from uuid import uuid4

# Feature flag to enforce watermark validation. Default off for backward compatibility.
ENFORCE_WATERMARK = os.getenv("ENFORCE_WATERMARK", "false").lower() == "true"

def _validate_watermark(payload: "ForecastRequest", notes: list[str]) -> None:
    """Validate watermark consistency without asserting upstream completeness."""
    ts = payload.watermark_timestamp
    if ts is None:
        if ENFORCE_WATERMARK:
            raise HTTPException(status_code=422, detail="watermark_timestamp is required when ENFORCE_WATERMARK is enabled.")
        notes.append("No sales watermark supplied; feed completeness is unknown.")
        if payload.is_final is True:
            raise HTTPException(status_code=422, detail="is_final cannot be true without a watermark_timestamp.")
        return
    notes.append(
        "Watermark and finality are caller-supplied metadata; the upstream backend owns "
        "authoritative sales-feed completeness and revision guarantees."
    )
    if ts.tzinfo is None or ts.utcoffset() is None:
        raise HTTPException(status_code=422, detail="watermark_timestamp must be timezone-aware.")
    watermark_utc = ts.astimezone(timezone.utc)
    if watermark_utc > datetime.now(timezone.utc) + timedelta(seconds=30):
        raise HTTPException(status_code=422, detail="watermark_timestamp cannot be in the future.")
    if ENFORCE_WATERMARK and payload.is_final is None:
        raise HTTPException(status_code=422, detail="is_final is required when ENFORCE_WATERMARK is enabled.")
    if payload.is_final is not True:
        notes.append("Sales feed is not certified final; watermark does not establish completeness.")
    for record in payload.sales or []:
        raw = record.get("soldAt", record.get("sold_at"))
        if raw is None:
            continue
        try:
            sold_at = raw if isinstance(raw, datetime) else datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=422, detail="sales record soldAt must be an ISO8601 datetime.") from exc
        if sold_at.tzinfo is None or sold_at.utcoffset() is None:
            raise HTTPException(status_code=422, detail="sales record soldAt must be timezone-aware.")
        if sold_at.astimezone(timezone.utc) > watermark_utc:
            raise HTTPException(status_code=422, detail="sales record occurs after watermark_timestamp.")

import time
from datetime import date, timedelta
from dataclasses import replace

from fastapi import APIRouter, HTTPException

from app.schemas.dataset import PreparedDemandDataset
from app.schemas.forecasting import (
    AdvancedEvaluationSummary,
    DailyForecastPoint,
    DemandForecastResponse,
    ForecastRequest,
    ObservationEvidence,
)
from app.services.dataset_preparation import prepare_demand_dataset
from app.services.dataset_preparation.retail_profiling import RetailDataProfile, profile_retail_sales
from app.services.sales_processing import process_sales_records
from app.services.forecasting import forecast_demand
from app.services.forecasting.advanced_service import AdvancedForecastResult, forecast_product_advanced

router = APIRouter(prefix="/forecast", tags=["forecasting"])
logger = logging.getLogger("inventix.ai.forecasting")

# Bound requests with substantial headroom below the 30-second upstream timeout.
MAX_FORECAST_PRODUCTS = 25
MAX_HISTORY_DAYS_PER_PRODUCT = 730
MAX_TOTAL_HISTORY_DAYS = 1_500
MAX_SALES_RECORDS = 100_000
MAX_EVIDENCE_RECORDS = 100_000


def _emit_forecast_event(event_name: str, **fields) -> None:
    """Emit bounded operational fields without tenant identity or business data."""
    try:
        logger.info("ai_forecast_event", extra={"event_name": event_name, **fields})
    except Exception:
        # An observability handler failure must not affect forecast availability.
        pass


def _apply_observation_evidence(
    dataset: PreparedDemandDataset,
    evidence: list[ObservationEvidence] | None,
    sales_profile: RetailDataProfile | None = None,
) -> PreparedDemandDataset:
    """Keep only proven complete, available, uncensored days in model inputs.

    Recorded sales rows alone are not completeness evidence. A zero-sales day is
    materialized only when an explicit evidence row certifies complete capture,
    availability, and no demand censoring.
    """
    evidence_by_key: dict[tuple[str, str], ObservationEvidence] = {}
    product_ids = {series.productId for series in dataset.products}
    for item in evidence or []:
        key = (item.productId, item.businessDate)
        if key in evidence_by_key:
            raise HTTPException(status_code=422, detail="Duplicate observationEvidence product/date pair.")
        if item.productId not in product_ids:
            raise HTTPException(status_code=422, detail="observationEvidence references an unknown product.")
        evidence_by_key[key] = item

    qualified_products = []
    excluded_unqualified_days = 0
    zero_evidence_excluded_for_raw_sales = 0
    evidence_excluded_for_unqualifiable_sales = 0
    notes = list(dataset.notes)
    for series in dataset.products:
        observed_by_date = {row.date: row for row in series.observations}
        exclusion_reasons: dict[str, int] = {
            "missing_completeness_evidence": 0,
            "incomplete_sales_feed": 0,
            "inventory_unavailable": 0,
            "demand_censoring": 0,
            "duplicate_or_ambiguous_sale_identity": 0,
        }
        qualified_by_date = {}
        for day, row in observed_by_date.items():
            item = evidence_by_key.get((series.productId, day))
            if (
                sales_profile is not None
                and sales_profile.has_unqualifiable_sales_for_date(series.productId, day)
            ):
                excluded_unqualified_days += 1
                evidence_excluded_for_unqualifiable_sales += 1
                exclusion_reasons["duplicate_or_ambiguous_sale_identity"] += 1
                if (
                    item is not None
                    and item.unitsSold == 0
                    and sales_profile.has_raw_sales_for_date(series.productId, day)
                ):
                    zero_evidence_excluded_for_raw_sales += 1
                continue
            if item is None:
                excluded_unqualified_days += 1
                exclusion_reasons["missing_completeness_evidence"] += 1
                continue
            if item.unitsSold != row.observedQuantity:
                raise HTTPException(
                    status_code=422,
                    detail="observationEvidence unitsSold must match aggregated sales for recorded dates.",
                )
            if (
                item.completeness == "complete"
                and item.availability == "available"
                and item.demandCensoring == "none"
            ):
                qualified_by_date[day] = row
            else:
                excluded_unqualified_days += 1
                # Primary reason precedence for a recorded observation:
                # duplicate/ambiguous identity, missing completeness evidence,
                # incomplete feed, unavailable inventory, then demand censoring.
                # Secondary failures are not also counted in this primary breakdown.
                if item.completeness != "complete":
                    exclusion_reasons["incomplete_sales_feed"] += 1
                elif item.availability != "available":
                    exclusion_reasons["inventory_unavailable"] += 1
                elif item.demandCensoring != "none":
                    exclusion_reasons["demand_censoring"] += 1

        for (product_id, day), item in evidence_by_key.items():
            if product_id != series.productId:
                continue
            if day in observed_by_date:
                continue
            if (
                item.unitsSold == 0
                and sales_profile is not None
                and sales_profile.has_unqualifiable_sales_for_date(series.productId, day)
            ):
                evidence_excluded_for_unqualifiable_sales += 1
                if sales_profile.has_raw_sales_for_date(series.productId, day):
                    zero_evidence_excluded_for_raw_sales += 1
                continue
            if (
                item.unitsSold == 0
                and sales_profile is not None
                and sales_profile.has_raw_sales_for_date(series.productId, day)
            ):
                zero_evidence_excluded_for_raw_sales += 1
                continue
            if item.unitsSold != 0:
                raise HTTPException(
                    status_code=422,
                    detail="Positive observationEvidence unitsSold requires matching sales records.",
                )
            if (
                item.completeness == "complete"
                and item.availability == "available"
                and item.demandCensoring == "none"
            ):
                from app.schemas.dataset import DemandObservation
                qualified_by_date[day] = DemandObservation(
                    date=day, observedQuantity=0, saleCount=0
                )

        qualified_rows = [qualified_by_date[day] for day in sorted(qualified_by_date)]
        first_date = series.firstObservedDate
        last_date = series.lastObservedDate
        history_span_days = series.historySpanDays
        if qualified_rows:
            first_date = qualified_rows[0].date
            last_date = qualified_rows[-1].date
            start = date.fromisoformat(first_date)
            end = date.fromisoformat(last_date)
            history_span_days = (end - start).days + 1
            qualified_dates = {row.date for row in qualified_rows}
            missing_dates = [
                day for day in series.missingDates
                if day not in qualified_dates
            ]
        else:
            # Preserve the source history window and its known gaps for audit when
            # every day is excluded; no model receives these unqualified rows.
            missing_dates = list(series.missingDates)
        original_observation_count = len(observed_by_date)
        qualified_original_count = sum(
            1 for day in observed_by_date if day in qualified_by_date
        )
        excluded_observation_count = original_observation_count - qualified_original_count
        notes.append(
            "Task A1: "
            f"product={series.productId}; "
            "originalRecordedObservations="
            f"{original_observation_count}; "
            "qualifiedModelInputObservations="
            f"{len(qualified_rows)} (includes synthesized zero-sales observations); "
            "excludedRecordedObservations="
            f"{excluded_observation_count}; "
            f"missingCalendarDates={len(missing_dates)}; "
            "exclusionReasons="
            f"{','.join(f'{reason}={count}' for reason, count in exclusion_reasons.items())}"
        )
        qualified_products.append(series.model_copy(update={
            "firstObservedDate": first_date,
            "lastObservedDate": last_date,
            "historySpanDays": history_span_days,
            "observations": qualified_rows,
            "observationCount": len(qualified_rows),
            "totalObservedQuantity": sum(row.observedQuantity for row in qualified_rows),
            "missingDates": missing_dates,
        }))

    notes.append(
        "Task 11B: only days with explicit complete-feed, available-inventory, and uncensored-demand evidence are eligible for forecasting; recorded sales rows alone do not establish completeness. Missing or unsupported days remain unknown and are not zero-imputed."
    )
    if excluded_unqualified_days:
        notes.append(
            f"Task 11B: excluded {excluded_unqualified_days} recorded or evidenced product-days "
            "from model inputs because completeness, availability, or demand-censoring "
            "evidence was absent or did not satisfy the qualification rules."
        )
    if zero_evidence_excluded_for_raw_sales:
        notes.append(
            "Task 11C: excluded zero-demand evidence for "
            f"{zero_evidence_excluded_for_raw_sales} product-days because raw sale rows "
            "were present or could not be mapped safely."
        )
    if evidence_excluded_for_unqualifiable_sales:
        notes.append(
            "Task 11C: excluded observation evidence for "
            f"{evidence_excluded_for_unqualifiable_sales} product-days because raw sale "
            "rows were invalid, identity-ambiguous, or had repeated sale-item IDs."
        )
    return dataset.model_copy(update={"products": qualified_products, "notes": notes})


@router.post("", response_model=DemandForecastResponse)
@router.post("/generate", response_model=DemandForecastResponse)
def generate_forecast(payload: ForecastRequest) -> DemandForecastResponse:
    """Generate per-product demand forecasts and chronological holdout evaluation.

    Accepts pre-aggregated Task 2 dataset or raw sales records.
    Keeps route handler thin by delegating all logic to the forecasting service.
    """
    forecast_run_id = str(uuid4())
    notes: list[str] = []
    _validate_watermark(payload, notes)

    started = time.perf_counter()
    sales_record_count = len(payload.sales or [])
    if sales_record_count > MAX_SALES_RECORDS:
        _emit_forecast_event(
            "forecast.rejected_oversized",
            reason="sales_record_count",
            observed_count=sales_record_count,
            configured_limit=MAX_SALES_RECORDS,
        )
        raise HTTPException(
            status_code=413,
            detail=f"Forecast request exceeds the maximum of {MAX_SALES_RECORDS} sales records.",
        )
    submitted_evidence_count = (
        sales_record_count
        + len(payload.stockEvents)
        + len(payload.observationEvidence or [])
        + (
            sum(len(series.observations) for series in payload.dataset.products)
            if payload.dataset is not None
            else 0
        )
    )
    if submitted_evidence_count > MAX_EVIDENCE_RECORDS:
        raise HTTPException(status_code=413, detail="Forecast request exceeds the evidence record limit.")

    if payload.dataset is None:
        profile = profile_retail_sales(
            payload.sales,
            payload.stockEvents,
            payload.observationEvidence,
        )
        processor_result = process_sales_records(profile.sales_for_preparation)
        dataset = prepare_demand_dataset(processor_result)
        profile = replace(profile, report=profile.report.model_copy(update={
            "rows_retained_after_processor_deduplication": processor_result.valid_count,
            "processor_duplicate_rows_count": processor_result.duplicate_count,
        }))
    else:
        profile = profile_retail_sales([], payload.stockEvents, payload.observationEvidence)
        dataset = payload.dataset

    # Capture original observation counts per product before qualification
    # These counts describe observations in the prepared source dataset; they
    # do not include invalid or repeated raw sale rows removed by profiling.
    original_observation_counts = {p.productId: p.observationCount for p in dataset.products}

    # the number of observations that proceed into forecasting.
    submitted_product_count = len(dataset.products)
    submitted_history_days = [series.historySpanDays for series in dataset.products]
    if submitted_product_count > MAX_FORECAST_PRODUCTS:
        _emit_forecast_event(
            "forecast.rejected_oversized", reason="product_count",
            observed_count=submitted_product_count, configured_limit=MAX_FORECAST_PRODUCTS,
        )
        raise HTTPException(status_code=413, detail=f"Forecast request exceeds the maximum of {MAX_FORECAST_PRODUCTS} products.")
    if max(submitted_history_days, default=0) > MAX_HISTORY_DAYS_PER_PRODUCT:
        _emit_forecast_event(
            "forecast.rejected_oversized", reason="history_days_per_product",
            observed_count=max(submitted_history_days), configured_limit=MAX_HISTORY_DAYS_PER_PRODUCT,
        )
        raise HTTPException(status_code=413, detail=f"Forecast history exceeds the maximum of {MAX_HISTORY_DAYS_PER_PRODUCT} days per product.")
    if sum(submitted_history_days) > MAX_TOTAL_HISTORY_DAYS:
        _emit_forecast_event(
            "forecast.rejected_oversized", reason="aggregate_history_days",
            observed_count=sum(submitted_history_days), configured_limit=MAX_TOTAL_HISTORY_DAYS,
        )
        raise HTTPException(status_code=413, detail=f"Forecast request exceeds the maximum aggregate history workload of {MAX_TOTAL_HISTORY_DAYS} product-days.")
    prepared_sale_count = sum(
        row.saleCount for series in dataset.products for row in series.observations
    )
    source_series_metadata = {
        series.productId: {
            "observationCount": series.observationCount,
            "historySpanDays": series.historySpanDays,
            "missingDatesCount": len(series.missingDates),
        }
        for series in dataset.products
    }
    dataset = _apply_observation_evidence(dataset, payload.observationEvidence, profile)
    profile = replace(profile, report=profile.report.model_copy(update={
        "prepared_sale_count": prepared_sale_count,
        "forecast_qualified_sale_count": sum(
            row.saleCount for series in dataset.products for row in series.observations
        ),
    }))
    notes.append(
        "Task A1 request profile: "
        f"rawSalesRowsReceived={profile.report.raw_sales_rows_received}; "
        f"invalidSalesRows={profile.report.invalid_sales_rows_count}; "
        f"repeatedSaleItemIdGroups={profile.report.repeated_sale_item_id_groups}; "
        f"preparedSaleCount={profile.report.prepared_sale_count}; "
        f"forecastQualifiedSaleCount={profile.report.forecast_qualified_sale_count}"
    )
    _emit_forecast_event("forecast.data_qualification", **profile.report.model_dump())
    # Explicit legacy impute_zero requests are accepted for request compatibility,
    # but the production endpoint never uses them without trusted daily evidence.
    effective_missing_date_policy = "exclude"
    product_count = len(dataset.products)
    history_days_total = sum(series.historySpanDays for series in dataset.products)
    if product_count > MAX_FORECAST_PRODUCTS:
        _emit_forecast_event(
            "forecast.rejected_oversized", reason="product_count",
            observed_count=product_count, configured_limit=MAX_FORECAST_PRODUCTS,
        )
        raise HTTPException(
            status_code=413,
            detail=f"Forecast request exceeds the maximum of {MAX_FORECAST_PRODUCTS} products.",
        )
    longest_history = max((series.historySpanDays for series in dataset.products), default=0)
    if longest_history > MAX_HISTORY_DAYS_PER_PRODUCT:
        _emit_forecast_event(
            "forecast.rejected_oversized", reason="history_days_per_product",
            observed_count=longest_history, configured_limit=MAX_HISTORY_DAYS_PER_PRODUCT,
        )
        raise HTTPException(
            status_code=413,
            detail=(
                "Forecast history exceeds the maximum of "
                f"{MAX_HISTORY_DAYS_PER_PRODUCT} days per product."
            ),
        )
    if history_days_total > MAX_TOTAL_HISTORY_DAYS:
        _emit_forecast_event(
            "forecast.rejected_oversized", reason="aggregate_history_days",
            observed_count=history_days_total, configured_limit=MAX_TOTAL_HISTORY_DAYS,
        )
        raise HTTPException(
            status_code=413,
            detail=(
                "Forecast request exceeds the maximum aggregate history workload of "
                f"{MAX_TOTAL_HISTORY_DAYS} product-days."
            ),
        )

    response = forecast_demand(
        data=dataset,
        forecast_horizon_days=payload.forecastHorizonDays,
        window_days=payload.windowDays,
        missing_date_policy=effective_missing_date_policy,
        run_evaluation=payload.runEvaluation,
        eval_horizon_days=payload.evalHorizonDays,
        forecast_run_id=forecast_run_id,
    )
    # Keep the operation identity authoritative even when a service adapter is mocked.
    response = response.model_copy(update={"forecast_run_id": forecast_run_id})

    advanced_forecasts = []
    candidate_failure_count = 0
    advanced_error_count = 0
    invalid_output_count = 0
    for series, baseline in zip(dataset.products, response.forecasts):
        warnings: list[str] = []
        result: AdvancedForecastResult | None = None
        try:
            if series.observationCount == 0:
                raise ValueError("No qualified observations are available for advanced forecasting.")
            result = forecast_product_advanced(
                series,
                horizon=payload.forecastHorizonDays,
                eval_horizon_days=payload.evalHorizonDays,
                window_days=payload.windowDays,
                missing_date_policy=effective_missing_date_policy,
                forecast_run_id=forecast_run_id,
            )
            warnings.extend(result.notes or [])
        except Exception:
            # The established moving-average path remains available if selection
            # or the selected model's final fit fails unexpectedly.
            warnings.append("Advanced forecasting failed; moving-average fallback was used.")
            advanced_error_count += 1

        advanced_points: list[DailyForecastPoint] | None = None
        if result is not None and result.predictions:
            try:
                advanced_points = [
                    DailyForecastPoint.model_validate(
                        point.model_dump() if hasattr(point, "model_dump") else point
                    ).model_copy(update={"forecast_run_id": forecast_run_id})
                    for point in result.predictions
                ]
                expected_dates = [point.date for point in baseline.predictions]
                if (
                    len(advanced_points) != payload.forecastHorizonDays
                    or [point.date for point in advanced_points] != expected_dates
                    or any(
                        not math.isfinite(point.predictedQuantityFloat)
                        or point.predictedQuantity < 0
                        or point.predictedQuantityFloat < 0
                        for point in advanced_points
                    )
                ):
                    advanced_points = None
            except (TypeError, ValueError):
                advanced_points = None

        if result is not None and result.predictions and advanced_points is None:
            warnings.append(
                "Advanced model returned invalid forecast points; moving-average fallback was used."
            )
            invalid_output_count += 1
        elif result is not None and not advanced_points and baseline.predictions:
            warnings.append(
                "Advanced selection produced no forecast; moving-average fallback was used."
            )

        use_advanced = advanced_points is not None
        if result is not None:
            candidate_failure_count += result.candidate_failure_count
        predictions = advanced_points if use_advanced else baseline.predictions
        selector_fallback = bool(
            result is not None and result.champion_model is None and use_advanced
        )
        fallback_used = selector_fallback or (not use_advanced and bool(baseline.predictions))

        advanced_evaluation = None
        if result is not None and result.comparable_fold_count > 0:
            raw_metrics = result.aggregate_metrics
            metrics = {
                name: value
                if isinstance(value, (int, float))
                and not isinstance(value, bool)
                and math.isfinite(value)
                and value >= 0
                else None
                for name in ("mae", "rmse", "wape")
                for value in [raw_metrics.get(name)]
            }
            if any(value is not None for value in metrics.values()):
                advanced_evaluation = AdvancedEvaluationSummary(
                    forecast_run_id=forecast_run_id,
                    primaryMetric=(
                        result.primary_metric
                        if result.primary_metric in {"wape", "mae", "rmse"}
                        else None
                    ),
                    mae=metrics.get("mae"),
                    rmse=metrics.get("rmse"),
                    wape=metrics.get("wape"),
                    comparableFoldCount=result.comparable_fold_count,
                    explanation=result.explanation,
                )

        actual_model = (
            result.champion_model
            if use_advanced and result is not None and result.champion_model
            else result.fallback_model
            if use_advanced and result is not None and result.fallback_model
            else baseline.modelName
        )
        source_meta = source_series_metadata.get(series.productId, {})
        qualification_note = next(
            (
                note
                for note in dataset.notes
                if note.startswith("Task A1: ") and f"product={series.productId};" in note
            ),
            None,
        )
        readiness_note = None
        if baseline.status == "insufficient_history":
            source_count = int(source_meta.get("observationCount", 0))
            qualified_count = series.observationCount
            if source_count == 0:
                readiness_note = (
                    "Insufficient forecasting history: no source observations were available "
                    "for this product."
                )
            elif qualified_count == 0:
                readiness_note = (
                    f"Insufficient forecasting history: {source_count} source observations "
                    f"were available, but none remain after evidence qualification."
                )
            else:
                readiness_note = (
                    f"Insufficient forecasting history: {qualified_count} qualified observations "
                    f"remain, but the forecasting service found insufficient history."
                )
        elif baseline.status == "limited_history":
            readiness_note = (
                f"Limited forecasting history: {series.observationCount} qualified observations "
                f"span {series.historySpanDays} calendar days."
            )
        elif baseline.status == "intermittent_demand":
            readiness_note = (
                f"Intermittent demand: {len(series.missingDates)} missing calendar dates "
                f"remain within the {series.historySpanDays}-day qualified history span."
            )
        else:
            readiness_note = (
                f"Ready: {series.observationCount} qualified observations span "
                f"{series.historySpanDays} calendar days."
            )
        product_notes = list(baseline.notes)
        if qualification_note:
            product_notes.append(qualification_note)
        if readiness_note:
            product_notes.append(readiness_note)
        advanced_forecasts.append(
            baseline.model_copy(
                update={
                    "modelName": actual_model,
                    "predictions": predictions,
                    "selectionStatus": result.status if result is not None else None,
                    "selectedModel": result.champion_model if result is not None else None,
                    "advancedEvaluation": advanced_evaluation,
                    "fallbackUsed": fallback_used,
                    "warnings": warnings,
                    "notes": product_notes,
                    "forecast_run_id": forecast_run_id,
                }
            )
        )

    final_response = response.model_copy(update={
        "forecasts": advanced_forecasts,
        "notes": [*response.notes, *dataset.notes, *notes],
        "missingDatePolicy": effective_missing_date_policy,
    })
    model_counts: dict[str, int] = {}
    status_counts: dict[str, int] = {}
    for forecast in final_response.forecasts:
        model_counts[forecast.modelName] = model_counts.get(forecast.modelName, 0) + 1
        status = forecast.selectionStatus or "advanced_error"
        status_counts[status] = status_counts.get(status, 0) + 1
    _emit_forecast_event(
        "forecast.completed",
        duration_ms=round((time.perf_counter() - started) * 1000, 3),
        product_count=product_count,
        selection_status_counts=status_counts,
        model_counts=model_counts,
        fallback_count=sum(fallback.fallbackUsed for fallback in final_response.forecasts),
        insufficient_evidence_count=status_counts.get("insufficient_evidence", 0),
        candidate_failure_count=candidate_failure_count,
        evaluation_failure_count=candidate_failure_count,
        advanced_error_count=advanced_error_count,
        invalid_forecast_output_count=invalid_output_count,
    )
    return final_response
