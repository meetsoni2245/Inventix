"""Paired output/performance comparison of HEAD evaluator and optimized evaluator."""

from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
import statistics
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import ModuleType

from app.api import forecasting as forecast_api
from app.services.forecasting import advanced_service
from benchmarks.forecasting_benchmark import benchmark_scenario, host_facts


REPO_ROOT = Path(__file__).resolve().parents[3]
BASELINE_PATH = "apps/ai-service/app/services/forecasting/evaluation.py"


def load_head_baseline() -> tuple[ModuleType, str, str]:
    revision = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, text=True
    ).strip()
    source = subprocess.check_output(
        ["git", "show", f"HEAD:{BASELINE_PATH}"], cwd=REPO_ROOT, text=True
    )
    name = "_task10_phase_e_head_evaluation"
    module = ModuleType(name)
    module.__file__ = f"{revision}:{BASELINE_PATH}"
    sys.modules[name] = module
    exec(compile(source, module.__file__, "exec"), module.__dict__)
    return module, revision, hashlib.sha256(source.encode()).hexdigest()


def _response_differences(left, right, path="$", limit=100):
    differences = []

    def visit(a, b, current):
        if len(differences) >= limit:
            return
        if type(a) is not type(b):
            differences.append({"path": current, "baseline": a, "optimized": b})
        elif isinstance(a, dict):
            for key in sorted(set(a) | set(b)):
                if key not in a or key not in b:
                    differences.append({
                        "path": f"{current}.{key}",
                        "baseline": a.get(key, "<missing>"),
                        "optimized": b.get(key, "<missing>"),
                    })
                    if len(differences) >= limit:
                        return
                else:
                    visit(a[key], b[key], f"{current}.{key}")
        elif isinstance(a, list):
            if len(a) != len(b):
                differences.append({"path": f"{current}.length", "baseline": len(a), "optimized": len(b)})
            for index, (a_item, b_item) in enumerate(zip(a, b)):
                visit(a_item, b_item, f"{current}[{index}]")
                if len(differences) >= limit:
                    return
        elif a != b:
            differences.append({"path": current, "baseline": a, "optimized": b})

    visit(left, right, path)
    return differences


def _run_mode(products: int, history_days: int, evaluator, label: str) -> dict:
    original_evaluator = advanced_service.evaluate_models_walk_forward
    original_route = forecast_api.generate_forecast
    captured = []

    def capture(request):
        response = original_route(request)
        captured.append(response.model_dump(mode="json"))
        return response

    advanced_service.evaluate_models_walk_forward = evaluator
    forecast_api.generate_forecast = capture
    try:
        benchmark = benchmark_scenario(products, history_days, repeats=1)
    finally:
        advanced_service.evaluate_models_walk_forward = original_evaluator
        forecast_api.generate_forecast = original_route

    output = captured[-1] if captured else None
    canonical = json.dumps(output, sort_keys=True, separators=(",", ":")) if output is not None else None
    accounting = benchmark.get("product_accounting", {})
    return {
        "mode": label,
        "scenario_status": benchmark.get("scenario_status"),
        "response_signature_sha256": hashlib.sha256(canonical.encode()).hexdigest() if canonical else None,
        "response": output,
        "timings": {
            "active_route_mean_ms": benchmark.get("combined_active_api", {}).get("mean_ms"),
            "active_route_median_ms": benchmark.get("combined_active_api", {}).get("median_ms"),
            "walk_forward_ms": benchmark.get("combined_active_api", {}).get("stage_means_ms", {}).get("walk_forward_evaluation_ms"),
            "dataset_preparation_mean_ms": benchmark.get("dataset_preparation", {}).get("mean_ms"),
            "final_fit_and_forecast_ms": benchmark.get("combined_active_api", {}).get("stage_means_ms", {}).get("final_champion_fit_and_forecast_ms"),
            "per_product_timing_mean_ms": benchmark.get("per_product_advanced_ms", {}).get("mean"),
            "per_product_timing_median_ms": benchmark.get("per_product_advanced_ms", {}).get("median"),
            "per_product_timing_samples": benchmark.get("per_product_advanced_ms", {}).get("samples"),
            "python_peak_bytes": benchmark.get("combined_active_api", {}).get("peak_python_bytes_max"),
            "sampled_peak_rss_bytes": benchmark.get("combined_active_api", {}).get("sampled_peak_rss_bytes_max"),
        },
        "product_accounting": accounting,
        "selection_status_distribution": benchmark.get("selection_status_distribution", {}),
        "model_selection_distribution": benchmark.get("model_selection_distribution", {}),
        "selected_champion_distribution": (
            dict(Counter(
                forecast.get("selectedModel") or "none"
                for forecast in output.get("forecasts", [])
            )) if output else {}
        ),
        "fallback_count": benchmark.get("fallback_count"),
    }


def _summary(pairs: list[dict], label: str) -> dict:
    fields = (
        "active_route_mean_ms", "walk_forward_ms", "dataset_preparation_mean_ms",
        "final_fit_and_forecast_ms", "per_product_timing_median_ms",
        "python_peak_bytes", "sampled_peak_rss_bytes",
    )
    summary = {}
    for mode in ("baseline", "optimized"):
        records = [pair[mode]["timings"] for pair in pairs]
        summary[mode] = {}
        for field in fields:
            values = [record[field] for record in records if record.get(field) is not None]
            summary[mode][field] = {
                "samples": len(values),
                "median": statistics.median(values) if values else None,
                "min": min(values) if values else None,
                "max": max(values) if values else None,
            }
    summary["paired_median_change_percent"] = {}
    for field in fields:
        changes = []
        for pair in pairs:
            before = pair["baseline"]["timings"].get(field)
            after = pair["optimized"]["timings"].get(field)
            if before is not None and after is not None and before != 0:
                changes.append((after / before - 1) * 100)
        summary["paired_median_change_percent"][field] = statistics.median(changes) if changes else None
    summary["all_forecast_responses_exactly_equal"] = all(pair["response_equal"] for pair in pairs)
    summary["all_product_accounting_reconciles"] = all(
        pair[mode]["product_accounting"].get("input_equals_prepared_plus_excluded", False)
        and pair[mode]["product_accounting"].get("prepared_equals_response_plus_missing", False)
        and pair[mode]["product_accounting"].get("selection_outcomes_reconcile_with_response", False)
        and pair[mode]["product_accounting"].get("timing_samples_match_prepared_count", False)
        for pair in pairs for mode in ("baseline", "optimized")
    )
    return summary


def run(output: Path, workloads: list[tuple[int, int, int]]) -> dict:
    baseline_module, revision, baseline_hash = load_head_baseline()
    baseline_eval = baseline_module.evaluate_models_walk_forward
    optimized_eval = __import__(
        "app.services.forecasting.evaluation", fromlist=["evaluate_models_walk_forward"]
    ).evaluate_models_walk_forward
    scenarios = []
    for products, days, pair_count in workloads:
        print(f"Phase E compare {products} products × {days} days, pairs={pair_count}", flush=True)
        pairs = []
        for pair_index in range(pair_count):
            order = ("baseline", "optimized") if pair_index % 2 == 0 else ("optimized", "baseline")
            modes = {}
            for label in order:
                evaluator = baseline_eval if label == "baseline" else optimized_eval
                print(f"  pair {pair_index + 1}: {label}", flush=True)
                modes[label] = _run_mode(products, days, evaluator, label)
            baseline_response = modes["baseline"]["response"]
            optimized_response = modes["optimized"]["response"]
            differences = _response_differences(baseline_response, optimized_response)
            response_equal = (
                baseline_response is not None
                and optimized_response is not None
                and not differences
            )
            pair = {
                "pair": pair_index + 1,
                "order": list(order),
                "baseline": modes["baseline"],
                "optimized": modes["optimized"],
                "response_equal": response_equal,
                "response_difference_count_capped": len(differences),
                "response_differences_first_100": differences,
            }
            pairs.append(pair)
        scenarios.append({
            "input_products": products,
            "history_days": days,
            "pair_count": pair_count,
            "pairs": pairs,
            "summary": _summary(pairs, f"{products}x{days}"),
        })
    return {
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "synthetic_only": True,
        "environment": host_facts(),
        "baseline_source": {
            "revision": revision,
            "path": BASELINE_PATH,
            "sha256": baseline_hash,
            "description": "Exact evaluator source read from Git HEAD; it predates request-local fold training-data reuse.",
        },
        "optimized_source": "Current working-tree app.services.forecasting.evaluation.evaluate_models_walk_forward",
        "methodology": {
            "same_seed": 7308,
            "same_candidate_set_and_folds": True,
            "pairs_alternate_execution_order": True,
            "one_measured_route_call_per_mode_per_pair": True,
            "one_warmup_call_per_mode": True,
            "timing_includes_tracemalloc_and_rss_sampling": True,
            "api_limits_temporarily_overridden_only_by_offline_benchmark": True,
        },
        "scenarios": scenarios,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--products", default="10:30:3,50:30:2,100:30:1,250:30:1,1:730:2")
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(f"refusing to overwrite Phase E artifact: {args.output}")
    try:
        workloads = [tuple(map(int, chunk.split(":"))) for chunk in args.products.split(",")]
        if any(len(item) != 3 or min(item) < 1 for item in workloads):
            raise ValueError
    except ValueError as exc:
        parser.error("products must be comma-separated product_count:history_days:pair_count triples")
        raise exc
    result = run(args.output, workloads)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "scenarios": len(result["scenarios"])}))


if __name__ == "__main__":
    main()
