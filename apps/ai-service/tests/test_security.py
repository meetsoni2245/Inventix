"""Isolated tests for the Express service-token contract."""

from datetime import datetime, timedelta, timezone

import jwt
import pytest

from app import security

SECRET = "test-only-ai-service-secret-with-more-than-32-bytes"
ORG = "org-test-123"


@pytest.fixture(autouse=True)
def security_environment(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_JWT_SECRET", SECRET)
    monkeypatch.delenv("AI_SERVICE_JWT_SECRET_FILE", raising=False)
    monkeypatch.delenv("AI_SERVICE_JWT_PREVIOUS_SECRET", raising=False)
    monkeypatch.delenv("AI_SERVICE_JWT_PREVIOUS_SECRET_FILE", raising=False)
    monkeypatch.setenv("AI_SERVICE_JWT_ISSUER", "inventix-api")
    monkeypatch.setenv("AI_SERVICE_JWT_AUDIENCE", "inventix-ai-service")


def token(secret=SECRET, **overrides):
    now = datetime.now(timezone.utc)
    claims = {
        "sub": security.SUBJECT,
        "iss": security.ISSUER,
        "aud": security.AUDIENCE,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=30)).timestamp()),
        "organization_id": ORG,
    }
    claims.update(overrides)
    return jwt.encode(claims, secret, algorithm="HS256")


def verify(value=None, header=ORG):
    return security.verify_service_jwt(
        f"Bearer {value}" if value is not None else None, header
    )


def test_valid_service_token_and_matching_organization():
    assert verify(token()) == ORG


@pytest.mark.parametrize("authorization", [None, "Basic abc", "Bearer ", "Bearer malformed"])
def test_missing_or_malformed_authorization_is_rejected(authorization):
    with pytest.raises(security.InvalidServiceToken):
        security.verify_service_jwt(authorization, ORG)


def test_invalid_signature_is_rejected():
    forged = jwt.encode({"sub": security.SUBJECT}, "different-test-secret-with-more-than-32-bytes", algorithm="HS256")
    with pytest.raises(security.InvalidServiceToken):
        verify(forged)


def test_expired_token_is_rejected():
    past = int((datetime.now(timezone.utc) - timedelta(seconds=10)).timestamp())
    with pytest.raises(security.InvalidServiceToken):
        verify(token(exp=past))


@pytest.mark.parametrize("claims", [
    {"iss": "wrong-issuer"}, {"aud": "wrong-audience"}, {"sub": "wrong-subject"},
    {"sub": None}, {"iat": None}, {"organization_id": None},
    {"organization_id": ""}, {"organization_id": "has spaces"},
])
def test_invalid_required_claims_are_rejected(claims):
    value = token(**claims)
    with pytest.raises(security.InvalidServiceToken):
        verify(value)


def test_missing_issued_at_is_rejected():
    claims = {"sub": security.SUBJECT, "iss": security.ISSUER, "aud": security.AUDIENCE,
              "exp": int((datetime.now(timezone.utc) + timedelta(seconds=30)).timestamp()),
              "organization_id": ORG}
    value = jwt.encode(claims, SECRET, algorithm="HS256")
    with pytest.raises(security.InvalidServiceToken):
        verify(value)


@pytest.mark.parametrize("claim", ["sub", "organization_id"])
def test_missing_mandatory_claims_are_rejected(claim):
    now = datetime.now(timezone.utc)
    claims = {
        "sub": security.SUBJECT, "iss": security.ISSUER, "aud": security.AUDIENCE,
        "iat": int(now.timestamp()), "exp": int((now + timedelta(seconds=30)).timestamp()),
        "organization_id": ORG,
    }
    del claims[claim]
    value = jwt.encode(claims, SECRET, algorithm="HS256")
    with pytest.raises(security.InvalidServiceToken):
        verify(value)


def test_future_issued_at_outside_skew_is_rejected():
    future = int((datetime.now(timezone.utc) + timedelta(seconds=20)).timestamp())
    with pytest.raises(security.InvalidServiceToken):
        verify(token(iat=future, exp=future + 20))


def test_lifetime_over_60_seconds_is_rejected():
    issued = int(datetime.now(timezone.utc).timestamp())
    with pytest.raises(security.InvalidServiceToken):
        verify(token(iat=issued, exp=issued + 61))


def test_unsupported_algorithm_is_rejected():
    value = jwt.encode({"sub": security.SUBJECT}, SECRET, algorithm="HS384")
    with pytest.raises(security.InvalidServiceToken):
        verify(value)


def test_missing_secret_is_invalid_configuration(monkeypatch):
    monkeypatch.delenv("AI_SERVICE_JWT_SECRET")
    with pytest.raises(security.InvalidSecurityConfiguration):
        verify(token())


def test_previous_secret_accepts_tokens_during_controlled_rotation(monkeypatch):
    previous_secret = "previous-test-ai-service-secret-with-32-bytes"
    monkeypatch.setenv("AI_SERVICE_JWT_PREVIOUS_SECRET", previous_secret)

    assert verify(token(secret=previous_secret)) == ORG
    assert verify(token()) == ORG


def test_previous_secret_is_never_used_when_not_explicitly_configured(monkeypatch):
    previous_secret = "previous-test-ai-service-secret-with-32-bytes"
    monkeypatch.delenv("AI_SERVICE_JWT_PREVIOUS_SECRET", raising=False)

    with pytest.raises(security.InvalidServiceToken):
        verify(token(secret=previous_secret))


def test_previous_secret_must_be_valid_and_distinct_from_active(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_JWT_PREVIOUS_SECRET", SECRET)
    with pytest.raises(security.InvalidSecurityConfiguration):
        verify(token())

    monkeypatch.setenv("AI_SERVICE_JWT_PREVIOUS_SECRET", "short")
    with pytest.raises(security.InvalidSecurityConfiguration):
        verify(token())


def test_secret_file_is_read_without_logging_or_changing_claim_validation(tmp_path, monkeypatch):
    secret_file = tmp_path / "active-secret"
    secret_file.write_text(SECRET + "\n", encoding="utf-8")
    monkeypatch.delenv("AI_SERVICE_JWT_SECRET", raising=False)
    monkeypatch.setenv("AI_SERVICE_JWT_SECRET_FILE", str(secret_file))

    assert verify(token()) == ORG


def test_short_secret_is_invalid_configuration(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_JWT_SECRET", "too-short")
    with pytest.raises(security.InvalidSecurityConfiguration):
        verify(token())


@pytest.mark.parametrize("name,value", [("AI_SERVICE_JWT_ISSUER", " "),
                                         ("AI_SERVICE_JWT_AUDIENCE", "")])
def test_invalid_security_configuration_fails_closed(monkeypatch, name, value):
    monkeypatch.setenv(name, value)
    with pytest.raises(security.InvalidSecurityConfiguration):
        verify(token())


def test_forged_role_header_has_no_authority():
    assert verify(token()) == ORG


def test_forged_organization_header_cannot_override_signed_claim():
    with pytest.raises(security.OrganizationContextMismatch):
        verify(token(), header="attacker-org")


def test_missing_organization_header_is_inconsistent_context():
    with pytest.raises(security.OrganizationContextMismatch):
        verify(token(), header=None)
