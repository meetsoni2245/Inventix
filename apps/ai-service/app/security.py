"""Authentication for trusted Express-to-AI service requests."""

from datetime import datetime, timezone
import os
import re
from pathlib import Path

import jwt

ISSUER = "inventix-api"
AUDIENCE = "inventix-ai-service"
SUBJECT = "inventix-api"
MAX_TOKEN_LIFETIME_SECONDS = 60
# Five seconds accommodates small host clock drift; lifetime remains capped separately.
CLOCK_SKEW_SECONDS = 5
_ORG_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")


class InvalidServiceToken(Exception):
    """A credential or its tenant context could not be validated."""


class InvalidSecurityConfiguration(Exception):
    """Required service authentication configuration is invalid."""


class OrganizationContextMismatch(Exception):
    """Authenticated organization header does not match the signed claim."""


def _read_secret(secret_name: str, file_name: str, required: bool) -> str | None:
    direct_value = os.getenv(secret_name)
    secret_file = os.getenv(file_name)
    if direct_value is not None and secret_file is not None:
        raise InvalidSecurityConfiguration
    if direct_value is None and secret_file is None:
        if required:
            raise InvalidSecurityConfiguration
        return None

    try:
        value = (
            direct_value
            if direct_value is not None
            else Path(secret_file).read_text(encoding="utf-8")
        )
    except (OSError, UnicodeError, TypeError):
        raise InvalidSecurityConfiguration
    if secret_file is not None:
        value = value.removesuffix("\n").removesuffix("\r")
    if len(value.encode("utf-8")) < 32 or not value.strip():
        raise InvalidSecurityConfiguration
    return value


def _configuration() -> tuple[tuple[str, ...], str, str]:
    secret = _read_secret("AI_SERVICE_JWT_SECRET", "AI_SERVICE_JWT_SECRET_FILE", True)
    if secret is None:
        raise InvalidSecurityConfiguration
    previous_secret = _read_secret(
        "AI_SERVICE_JWT_PREVIOUS_SECRET",
        "AI_SERVICE_JWT_PREVIOUS_SECRET_FILE",
        False,
    )
    issuer = os.getenv("AI_SERVICE_JWT_ISSUER", ISSUER)
    audience = os.getenv("AI_SERVICE_JWT_AUDIENCE", AUDIENCE)
    if not issuer.strip() or not audience.strip():
        raise InvalidSecurityConfiguration
    if previous_secret is not None and previous_secret == secret:
        raise InvalidSecurityConfiguration
    keys = (secret, previous_secret) if previous_secret is not None else (secret,)
    return keys, issuer, audience


def _organization_id(value: object) -> bool:
    return isinstance(value, str) and bool(_ORG_ID.fullmatch(value))


def verify_service_jwt(authorization: str | None, organization_header: str | None) -> str:
    """Verify the service JWT and exact-match its signed organization claim."""
    secrets, issuer, audience = _configuration()

    if not authorization or not authorization.startswith("Bearer "):
        raise InvalidServiceToken
    token = authorization[7:]
    if not token or token.strip() != token:
        raise InvalidServiceToken
    claims = None
    for secret in secrets:
        try:
            claims = jwt.decode(
                token,
                secret,
                algorithms=["HS256"],
                issuer=issuer,
                audience=audience,
                leeway=CLOCK_SKEW_SECONDS,
                options={
                    "require": ["sub", "iss", "aud", "iat", "exp", "organization_id"],
                    "verify_signature": True,
                    "verify_exp": True,
                    "verify_iat": True,
                    "verify_iss": True,
                    "verify_aud": True,
                },
            )
            break
        except (jwt.PyJWTError, TypeError, ValueError, OverflowError):
            continue
    if claims is None:
        raise InvalidServiceToken

    if claims.get("sub") != SUBJECT:
        raise InvalidServiceToken
    organization_id = claims.get("organization_id")
    if not _organization_id(organization_id):
        raise InvalidServiceToken
    issued_at, expires_at = claims.get("iat"), claims.get("exp")
    if not isinstance(issued_at, (int, float)) or isinstance(issued_at, bool):
        raise InvalidServiceToken
    if not isinstance(expires_at, (int, float)) or isinstance(expires_at, bool):
        raise InvalidServiceToken
    now = datetime.now(timezone.utc).timestamp()
    if (
        issued_at > now + CLOCK_SKEW_SECONDS
        or expires_at - issued_at > MAX_TOKEN_LIFETIME_SECONDS
    ):
        raise InvalidServiceToken
    if organization_header != organization_id:
        raise OrganizationContextMismatch
    return organization_id
