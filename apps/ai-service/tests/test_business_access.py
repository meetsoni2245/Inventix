"""Prefix-wide authentication tests for the FastAPI business boundary."""

from datetime import datetime, timedelta, timezone
import asyncio

import jwt
import pytest
from fastapi.testclient import TestClient

from app.main import BUSINESS_ROUTERS, app

SECRET = "isolated-route-test-secret-with-at-least-32-bytes"
ORG = "route-test-org"


@pytest.fixture(autouse=True)
def service_secret(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_JWT_SECRET", SECRET)
    monkeypatch.setenv("AI_SERVICE_JWT_ISSUER", "inventix-api")
    monkeypatch.setenv("AI_SERVICE_JWT_AUDIENCE", "inventix-ai-service")


def service_token(organization_id=ORG):
    now = datetime.now(timezone.utc)
    return jwt.encode({
        "sub": "inventix-api", "iss": "inventix-api", "aud": "inventix-ai-service",
        "iat": int(now.timestamp()), "exp": int((now + timedelta(seconds=30)).timestamp()),
        "organization_id": organization_id,
    }, SECRET, algorithm="HS256")


client = TestClient(app)


def test_every_registered_business_prefix_rejects_missing_or_invalid_credentials():
    for router in BUSINESS_ROUTERS:
        response = client.post(router.prefix, json={})
        assert response.status_code == 401, router.prefix
        response = client.post(router.prefix, json={}, headers={"Authorization": "Bearer forged"})
        assert response.status_code == 401, router.prefix


def test_valid_authentication_passes_boundary_even_for_unknown_path():
    response = client.get("/forecast/nested/unknown", headers={
        "Authorization": f"Bearer {service_token()}", "X-Organization-ID": ORG,
    })
    assert response.status_code == 404


def test_unknown_nested_paths_and_all_methods_are_protected():
    for router in BUSINESS_ROUTERS:
        for method in ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"):
            response = client.request(method, f"{router.prefix}/nested/unknown")
            assert response.status_code == 401, f"{method} {router.prefix}"


def test_trailing_slash_variants_are_protected():
    for router in BUSINESS_ROUTERS:
        response = client.get(f"{router.prefix}/")
        assert response.status_code == 401


def test_health_remains_public_and_adjacent_prefix_is_not_protected():
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok", "service": "inventix-ai-service"}
    assert client.get("/forecast-other").status_code == 404


def test_business_request_body_limit_rejects_before_auth_or_json_parsing():
    from app.main import MAX_BUSINESS_REQUEST_BODY_BYTES

    response = client.post(
        "/forecast/unknown",
        headers={"Content-Length": str(MAX_BUSINESS_REQUEST_BODY_BYTES + 1)},
        content=b"{}",
    )
    assert response.status_code == 413
    assert response.json() == {"detail": "Request body exceeds the 16 MiB limit"}


def test_business_request_body_limit_counts_chunked_body_without_content_length():
    from app.main import BusinessRequestBodyLimitMiddleware

    messages = iter((
        {"type": "http.request", "body": b"1234", "more_body": True},
        {"type": "http.request", "body": b"5678", "more_body": False},
    ))
    sent = []

    async def receive():
        return next(messages)

    async def endpoint(_scope, endpoint_receive, endpoint_send):
        await endpoint_receive()
        await endpoint_receive()
        await endpoint_send({"type": "http.response.start", "status": 200, "headers": []})

    async def send(message):
        sent.append(message)

    asyncio.run(BusinessRequestBodyLimitMiddleware(endpoint, max_body_bytes=6)(
        {"type": "http", "path": "/forecast/chunked", "headers": []}, receive, send
    ))
    assert sent[0]["status"] == 413
    assert b"16 MiB limit" in sent[1]["body"]


def test_mismatched_tenant_is_forbidden_and_forged_role_has_no_effect():
    response = client.post("/forecast", json={}, headers={
        "Authorization": f"Bearer {service_token()}",
        "X-Organization-ID": "attacker-org", "X-User-Role": "admin",
    })
    assert response.status_code == 403


def test_missing_secret_fails_closed(monkeypatch):
    monkeypatch.delenv("AI_SERVICE_JWT_SECRET")
    response = client.post("/forecast", json={})
    assert response.status_code == 503
