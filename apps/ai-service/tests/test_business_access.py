"""Fail-closed boundary tests for AI business endpoints."""

from fastapi.testclient import TestClient

from app.main import BUSINESS_ACCESS_UNAVAILABLE_MESSAGE, BUSINESS_ROUTERS, app


client = TestClient(app)


def test_registered_business_endpoints_are_contained() -> None:
    endpoints = [
        ("/sales/process", {}),
        ("/forecast", {}),
        ("/forecast/generate", {}),
        ("/stockout", {}),
        ("/stockout/detect", {}),
        ("/replenishment", {}),
        ("/replenishment/recommend", {}),
    ]

    for path, payload in endpoints:
        response = client.post(path, json=payload)
        assert response.status_code == 503, path
        assert response.json() == {"detail": BUSINESS_ACCESS_UNAVAILABLE_MESSAGE}


def test_business_access_is_denied_for_any_identity_or_forged_tenant_selector() -> None:
    for headers in (
        {},
        {"Authorization": "Bearer forged-token"},
        {
            "Authorization": "Bearer forged-token",
            "x-organization-id": "forged-organization",
            "x-user-role": "admin",
        },
    ):
        response = client.post("/forecast", json={}, headers=headers)
        assert response.status_code == 503
        assert response.json() == {"detail": BUSINESS_ACCESS_UNAVAILABLE_MESSAGE}


def test_business_prefix_contains_nested_paths_and_unsupported_methods() -> None:
    for router in BUSINESS_ROUTERS:
        for method in ("get", "put", "options"):
            response = client.request(method, f"{router.prefix}/nested/unknown")
            assert response.status_code == 503, f"{method.upper()} {router.prefix}"


def test_health_remains_public_and_adjacent_prefix_is_not_contained() -> None:
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok", "service": "inventix-ai-service"}

    neighboring_path = client.get("/forecast-other")
    assert neighboring_path.status_code == 404
