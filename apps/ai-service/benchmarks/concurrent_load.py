"""Bounded, local Uvicorn concurrency test for the protected forecast API.

Run from apps/ai-service. Uses only deterministic synthetic datasets and a
process-local test credential. It does not contact Express or production data.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import secrets
import socket
import statistics
import threading
import time
import tracemalloc
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

TEST_SECRET = secrets.token_urlsafe(48)
RESULTS_FILE = Path(__file__).resolve().parent / "results" / "concurrent_load.json"
MAX_CONCURRENCY = 5
MAX_REQUESTS_PER_SCENARIO = 100


def _percentile(samples: list[float], percentile: float, minimum_samples: int) -> float | None:
    if len(samples) < minimum_samples:
        return None
    ordered = sorted(samples)
    return ordered[min(len(ordered) - 1, math.ceil(percentile * len(ordered)) - 1)]


def _service_token(secret: str) -> str:
    import jwt

    now = int(datetime.now(timezone.utc).timestamp())
    return jwt.encode({
        "sub": "inventix-api",
        "iss": "inventix-api",
        "aud": "inventix-ai-service",
        "iat": now,
        "exp": now + 30,
        "organization_id": "local-load-test",
    }, secret, algorithm="HS256")


def _request(url: str, body: bytes, headers: dict[str, str], barrier: threading.Barrier, secret: str) -> dict:
    barrier.wait(timeout=30)
    started = time.perf_counter()
    request_headers = dict(headers)
    # Issue a fresh 30-second credential per simulated API call so a long
    # multi-minute benchmark doesn't accidentally test expired tokens.
    request_headers["Authorization"] = f"Bearer {_service_token(secret)}"
    request = urllib.request.Request(url, data=body, headers=request_headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            content = response.read()
            result = json.loads(content)
            forecasts = result.get("forecasts", [])
            points = [point for forecast in forecasts for point in forecast.get("predictions", [])]
            invalid_points = sum(
                not isinstance(point.get("predictedQuantity"), int)
                or point.get("predictedQuantity") < 0
                or not isinstance(point.get("predictedQuantityFloat"), (int, float))
                or not math.isfinite(point.get("predictedQuantityFloat"))
                or point.get("predictedQuantityFloat") < 0
                for point in points
            )
            response_signature = hashlib.sha256(
                json.dumps(forecasts, sort_keys=True, separators=(",", ":")).encode("utf-8")
            ).hexdigest()
            return {
                "latency_ms": (time.perf_counter() - started) * 1000,
                "status": response.status,
                "forecast_product_count": len(forecasts),
                "forecast_point_count": len(points),
                "invalid_forecast_point_count": invalid_points,
                "fallback_count": sum(bool(item.get("fallbackUsed")) for item in forecasts),
                "selection_status_counts": _counts(item.get("selectionStatus") for item in forecasts),
                "selected_model_counts": _counts(item.get("selectedModel") or "none" for item in forecasts),
                "response_signature": response_signature,
                "error": None,
            }
    except urllib.error.HTTPError as exc:
        exc.read()
        return {"latency_ms": (time.perf_counter() - started) * 1000,
                "status": exc.code, "forecast_product_count": 0,
                "forecast_point_count": 0, "invalid_forecast_point_count": 0,
                "fallback_count": 0,
                "selection_status_counts": {}, "selected_model_counts": {},
                "error": f"HTTP {exc.code}"}
    except Exception as exc:  # Record failures instead of aborting the load run.
        return {"latency_ms": (time.perf_counter() - started) * 1000,
                "status": None, "forecast_product_count": 0,
                "forecast_point_count": 0, "invalid_forecast_point_count": 0,
                "fallback_count": 0,
                "selection_status_counts": {}, "selected_model_counts": {},
                "error": type(exc).__name__}


def _counts(values) -> dict[str, int]:
    counts: dict[str, int] = {}
    for value in values:
        key = value or "missing"
        counts[key] = counts.get(key, 0) + 1
    return counts


def _run_group(url: str, body: bytes, secret: str, concurrency: int, total_requests: int) -> dict:
    if total_requests % concurrency:
        raise ValueError("requests-per-scenario must be divisible by each concurrency value")
    headers = {
        "Content-Type": "application/json",
        "X-Organization-ID": "local-load-test",
    }
    results = []
    cpu_before = time.process_time()
    rss_before = _memory_status()
    peak_rss = [rss_before]
    stop_sampler = threading.Event()

    def sample_rss() -> None:
        while not stop_sampler.is_set():
            current = _memory_status()
            if current is not None and (peak_rss[0] is None or current > peak_rss[0]):
                peak_rss[0] = current
            stop_sampler.wait(0.01)

    sampler = threading.Thread(target=sample_rss, daemon=True)
    sampler.start()
    tracemalloc.start()
    python_current_before = tracemalloc.get_traced_memory()[0]
    wall_started = time.perf_counter()
    try:
        with ThreadPoolExecutor(max_workers=concurrency) as pool:
            for _ in range(total_requests // concurrency):
                barrier = threading.Barrier(concurrency)
                futures = [pool.submit(_request, url, body, headers, barrier, secret) for _ in range(concurrency)]
                results.extend(future.result() for future in futures)
        python_current_after, peak_python = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
        stop_sampler.set()
        sampler.join()
    wall_seconds = time.perf_counter() - wall_started
    rss_after = _memory_status()
    latencies = [item["latency_ms"] for item in results]
    trend_window = min(20, len(latencies))
    errors = [item for item in results if item["error"] is not None]
    statuses = _counts(str(item["status"]) for item in results)
    selections: dict[str, int] = {}
    selected_models: dict[str, int] = {}
    for item in results:
        for key, value in item["selection_status_counts"].items():
            selections[key] = selections.get(key, 0) + value
        for key, value in item["selected_model_counts"].items():
            selected_models[key] = selected_models.get(key, 0) + value
    response_signatures = _counts(
        item["response_signature"] for item in results if item.get("response_signature")
    )
    return {
        "concurrency": concurrency,
        "request_count": total_requests,
        "success_count": sum(item["status"] == 200 for item in results),
        "forecast_product_count_total": sum(item["forecast_product_count"] for item in results),
        "forecast_point_count_total": sum(item["forecast_point_count"] for item in results),
        "invalid_forecast_point_count": sum(item["invalid_forecast_point_count"] for item in results),
        "failed_count": len(errors),
        "timeout_count": sum("timeout" in str(item["error"]).lower() for item in errors),
        "http_504_count": sum(item["status"] == 504 for item in results),
        "failures": errors,
        "mean_latency_ms": statistics.mean(latencies) if latencies else None,
        "median_latency_ms": statistics.median(latencies) if latencies else None,
        "p50_latency_ms": statistics.median(latencies) if latencies else None,
        "p95_latency_ms": _percentile(latencies, 0.95, 20),
        "p99_latency_ms": _percentile(latencies, 0.99, 100),
        "first_window_median_latency_ms": (
            statistics.median(latencies[:trend_window]) if trend_window else None
        ),
        "last_window_median_latency_ms": (
            statistics.median(latencies[-trend_window:]) if trend_window else None
        ),
        "latency_trend_window_requests": trend_window,
        "throughput_requests_per_second": total_requests / wall_seconds if wall_seconds else None,
        "wall_seconds": wall_seconds,
        "process_cpu_seconds": time.process_time() - cpu_before,
        "peak_python_bytes": peak_python,
        "current_python_bytes_before": python_current_before,
        "current_python_bytes_after": python_current_after,
        "current_python_growth_bytes": python_current_after - python_current_before,
        "sampled_rss_before_bytes": rss_before,
        "sampled_rss_after_bytes": rss_after,
        "rss_growth_bytes": (
            rss_after - rss_before
            if rss_before is not None and rss_after is not None else None
        ),
        "sampled_peak_rss_bytes": peak_rss[0],
        "sampled_rss_delta_bytes": (
            max(0, peak_rss[0] - rss_before)
            if peak_rss[0] is not None and rss_before is not None else None
        ),
        "fallback_count": sum(item["fallback_count"] for item in results),
        "selection_status_counts": selections,
        "selected_model_counts": selected_models,
        "response_signature_count": len(response_signatures),
        "response_signatures_consistent": len(response_signatures) <= 1,
        "response_signature_counts": response_signatures,
        "http_status_counts": statuses,
    }


def _memory_status() -> int | None:
    from benchmarks.forecasting_benchmark import _memory_status as read_memory

    return read_memory()


def run(args) -> dict:
    if args.max_concurrency > MAX_CONCURRENCY:
        raise ValueError(f"max-concurrency must be <= {MAX_CONCURRENCY} for this bounded harness")
    if args.requests_per_scenario > MAX_REQUESTS_PER_SCENARIO:
        raise ValueError(f"requests-per-scenario must be <= {MAX_REQUESTS_PER_SCENARIO}")
    if args.history_days > 730 or args.products > 25:
        raise ValueError("load scenarios must remain within current route admission limits")

    # Set an isolated throwaway credential only in this local benchmark process.
    names = (
        "AI_SERVICE_JWT_SECRET", "AI_SERVICE_JWT_SECRET_FILE",
        "AI_SERVICE_JWT_ISSUER", "AI_SERVICE_JWT_AUDIENCE",
        "AI_SERVICE_JWT_PREVIOUS_SECRET", "AI_SERVICE_JWT_PREVIOUS_SECRET_FILE",
    )
    previous = {name: os.environ.get(name) for name in names}
    os.environ["AI_SERVICE_JWT_SECRET"] = TEST_SECRET
    os.environ.pop("AI_SERVICE_JWT_SECRET_FILE", None)
    os.environ["AI_SERVICE_JWT_ISSUER"] = "inventix-api"
    os.environ["AI_SERVICE_JWT_AUDIENCE"] = "inventix-ai-service"
    os.environ.pop("AI_SERVICE_JWT_PREVIOUS_SECRET", None)
    os.environ.pop("AI_SERVICE_JWT_PREVIOUS_SECRET_FILE", None)

    try:
        import uvicorn
        from app.main import app
        from benchmarks.retail_data import make_dataset

        dataset = make_dataset(args.products, args.history_days).model_dump(mode="json")
        body = json.dumps({
            "dataset": dataset,
            "forecastHorizonDays": 7,
            "evalHorizonDays": 7,
            "windowDays": 7,
            "runEvaluation": True,
        }, separators=(",", ":")).encode()
        token = _service_token(TEST_SECRET)

        server_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server_socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        server_socket.bind(("127.0.0.1", 0))
        address = server_socket.getsockname()
        config = uvicorn.Config(app, log_level="critical", lifespan="off")
        server = uvicorn.Server(config)
        thread = threading.Thread(target=server.run, kwargs={"sockets": [server_socket]}, daemon=True)
        thread.start()
        deadline = time.monotonic() + 15
        while not server.started and thread.is_alive() and time.monotonic() < deadline:
            time.sleep(0.05)
        if not server.started:
            server.should_exit = True
            raise RuntimeError("local Uvicorn server did not start")

        url = f"http://127.0.0.1:{address[1]}/forecast"
        # A warm-up is explicitly outside measured request groups.
        warmup = _request(url, body, {
            "Content-Type": "application/json",
            "X-Organization-ID": "local-load-test",
        }, threading.Barrier(1), TEST_SECRET)
        if warmup["status"] != 200:
            raise RuntimeError(f"warm-up failed with HTTP status {warmup['status']}")

        groups = []
        for concurrency in args.concurrency:
            groups.append(_run_group(
                url, body, TEST_SECRET, concurrency, args.requests_per_scenario
            ))
        server.should_exit = True
        thread.join(timeout=10)
        signatures_across_groups = {
            signature
            for group in groups
            for signature in group["response_signature_counts"]
        }
        return {
            "synthetic_only": True,
            "network_scope": "loopback Uvicorn HTTP; excludes Express, Nginx, database, and deployment network",
            "products": args.products,
            "history_days": args.history_days,
            "request_body_bytes": len(body),
            "warmup_status": warmup["status"],
            "response_signatures_consistent_across_concurrency": len(signatures_across_groups) <= 1,
            "environment": {
                "python": os.sys.version,
                "platform": os.sys.platform,
                "logical_cpu_count": os.cpu_count(),
            },
            "groups": groups,
        }
    finally:
        for name, value in previous.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--products", type=int, default=1)
    parser.add_argument("--history-days", type=int, default=30)
    parser.add_argument("--concurrency", type=lambda value: [int(item) for item in value.split(",")], default=[1, 2, 5])
    parser.add_argument("--requests-per-scenario", type=int, default=20)
    parser.add_argument("--max-concurrency", type=int, default=5)
    parser.add_argument("--output", type=Path, default=RESULTS_FILE)
    args = parser.parse_args()
    if not args.concurrency or min(args.concurrency) < 1 or max(args.concurrency) > args.max_concurrency:
        parser.error("concurrency values must be between 1 and --max-concurrency")
    if args.requests_per_scenario < 20:
        parser.error("at least 20 requests are required to report p95")
    result = run(args)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps({
        "result_file": str(args.output),
        "synthetic_only": result["synthetic_only"],
        "group_count": len(result["groups"]),
    }))


if __name__ == "__main__":
    main()
