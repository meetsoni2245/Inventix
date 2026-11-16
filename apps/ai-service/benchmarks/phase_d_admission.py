"""Loopback HTTP verification of current forecasting request admission caps."""

from __future__ import annotations

import json
import os
import secrets
import socket
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import jwt
import uvicorn

from app.main import app
from app.schemas.dataset import PreparedDemandDataset
from benchmarks.retail_data import make_series


def _token(secret: str) -> str:
    now = int(datetime.now(timezone.utc).timestamp())
    return jwt.encode({
        "sub": "inventix-api", "iss": "inventix-api", "aud": "inventix-ai-service",
        "iat": now, "exp": now + 30, "organization_id": "phase-d-admission",
    }, secret, algorithm="HS256")


def _request(url: str, token: str, dataset: dict) -> dict:
    body = json.dumps({
        "dataset": dataset, "forecastHorizonDays": 1, "evalHorizonDays": 1,
        "windowDays": 7, "runEvaluation": False,
    }, separators=(",", ":")).encode()
    request = urllib.request.Request(url, data=body, method="POST", headers={
        "Content-Type": "application/json", "Authorization": f"Bearer {token}",
        "X-Organization-ID": "phase-d-admission",
    })
    started = time.perf_counter()
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            payload = json.loads(response.read())
            return {"status": response.status, "detail": None,
                    "response_products": len(payload.get("forecasts", [])),
                    "latency_ms": (time.perf_counter() - started) * 1000,
                    "request_body_bytes": len(body)}
    except urllib.error.HTTPError as exc:
        payload = json.loads(exc.read())
        return {"status": exc.code, "detail": payload.get("detail"),
                "response_products": None,
                "latency_ms": (time.perf_counter() - started) * 1000,
                "request_body_bytes": len(body)}


def run() -> dict:
    env_names = (
        "AI_SERVICE_JWT_SECRET", "AI_SERVICE_JWT_SECRET_FILE", "AI_SERVICE_JWT_ISSUER",
        "AI_SERVICE_JWT_AUDIENCE", "AI_SERVICE_JWT_PREVIOUS_SECRET",
        "AI_SERVICE_JWT_PREVIOUS_SECRET_FILE",
    )
    previous = {name: os.environ.get(name) for name in env_names}
    secret = secrets.token_urlsafe(48)
    os.environ["AI_SERVICE_JWT_SECRET"] = secret
    os.environ.pop("AI_SERVICE_JWT_SECRET_FILE", None)
    os.environ["AI_SERVICE_JWT_ISSUER"] = "inventix-api"
    os.environ["AI_SERVICE_JWT_AUDIENCE"] = "inventix-ai-service"
    os.environ.pop("AI_SERVICE_JWT_PREVIOUS_SECRET", None)
    os.environ.pop("AI_SERVICE_JWT_PREVIOUS_SECRET_FILE", None)
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", 0))
    address = sock.getsockname()
    server = uvicorn.Server(uvicorn.Config(app, log_level="critical", lifespan="off"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 15
        while not server.started and thread.is_alive() and time.monotonic() < deadline:
            time.sleep(0.05)
        if not server.started:
            raise RuntimeError("loopback Uvicorn server did not start")
        url, token = f"http://127.0.0.1:{address[1]}/forecast", _token(secret)

        def ds(products: int, days: int) -> dict:
            series = [make_series(index, days, pattern="stable") for index in range(products)]
            return PreparedDemandDataset(
                timezone="UTC", dateGrain="calendar-day", productCount=products,
                products=series,
                notes=["Deterministic synthetic admission-limit test data."],
            ).model_dump(mode="json")

        cases = [
            ("within_limits_1x30", ds(1, 30), 200),
            ("maximum_product_days_25x60", ds(25, 60), 200),
            ("maximum_per_product_history_1x730", ds(1, 730), 200),
            ("over_product_count_26x1", ds(26, 1), 413),
            ("over_aggregate_product_days_25x61", ds(25, 61), 413),
            ("over_per_product_history_1x731", ds(1, 731), 413),
        ]
        results = []
        for name, dataset, expected in cases:
            observed = _request(url, token, dataset)
            results.append({"case": name, "expected_status": expected,
                            "matches_expected": observed["status"] == expected, **observed})
        return {
            "synthetic_only": True,
            "network_scope": "loopback Uvicorn HTTP; no Express or database",
            "configured_limits_from_source": {
                "products": 25, "history_days_per_product": 730,
                "aggregate_product_days": 1500, "raw_sales_records": 100000,
                "body_bytes": 16 * 1024 * 1024,
            },
            "cases": results,
        }
    finally:
        server.should_exit = True
        thread.join(timeout=10)
        for name, value in previous.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value


def main() -> None:
    output = Path(__file__).resolve().parent / "results" / "task10_phase_d_api_admission_final.json"
    if output.exists():
        raise FileExistsError(f"refusing to overwrite {output}")
    result = run()
    output.write_text(json.dumps(result, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps({"result_file": str(output), "cases": len(result["cases"])}))


if __name__ == "__main__":
    main()
