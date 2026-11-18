import os
import jwt
import pytest
from datetime import datetime, timedelta, timezone
from fastapi.testclient import TestClient

# Ensure a valid secret for authentication tests (must be >=32 bytes for HS256)
os.environ["AI_SERVICE_JWT_SECRET"] = "test_secret_which_is_long_enough_1234567890ABCD"

from app.main import app

client = TestClient(app)

# Helper to generate JWTs
def generate_jwt(payload: dict, secret: str = None) -> str:
    if secret is None:
        secret = os.getenv("AI_SERVICE_JWT_SECRET", "test_secret")
    return jwt.encode(payload, secret, algorithm="HS256")

# Base valid claims
BASE_CLAIMS = {
    "sub": "inventix-api",
    "iss": "inventix-api",
    "aud": "inventix-ai-service",
    "iat": datetime.now(timezone.utc).timestamp(),
    "exp": (datetime.now(timezone.utc) + timedelta(seconds=30)).timestamp(),
    "organization_id": "test-org",
}


def test_missing_jwt_returns_401():
    response = client.post(
        "/forecast",
        json={},
        headers={"x-organization-id": "test-org"},
    )
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid service authentication"


def test_malformed_jwt_returns_401():
    token = "not.a.valid.jwt"
    response = client.post(
        "/forecast",
        json={},
        headers={"authorization": f"Bearer {token}", "x-organization-id": "test-org"},
    )
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid service authentication"


def test_expired_jwt_returns_401():
    expired_claims = dict(BASE_CLAIMS)
    expired_claims["exp"] = (datetime.now(timezone.utc) - timedelta(minutes=1)).timestamp()
    token = generate_jwt(expired_claims)
    response = client.post(
        "/forecast",
        json={},
        headers={"authorization": f"Bearer {token}", "x-organization-id": "test-org"},
    )
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid service authentication"


def test_organization_header_mismatch_returns_403():
    token = generate_jwt(BASE_CLAIMS)
    response = client.post(
        "/forecast",
        json={},
        headers={"authorization": f"Bearer {token}", "X-Organization-Id": "different-org"},
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "Organization context forbidden"


def test_missing_jwt_configuration_returns_503(monkeypatch):
    # Remove the secret env vars
    monkeypatch.delenv("AI_SERVICE_JWT_SECRET", raising=False)
    monkeypatch.delenv("AI_SERVICE_JWT_SECRET_FILE", raising=False)
    token = generate_jwt(BASE_CLAIMS, secret="dummy")
    response = client.post(
        "/forecast",
        json={},
        headers={"authorization": f"Bearer {token}", "x-organization-id": "test-org"},
    )
    assert response.status_code == 503
    assert response.json()["detail"] == "Service authentication unavailable"


def test_public_health_endpoint_is_accessible_without_auth():
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"
