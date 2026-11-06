from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.api.forecasting import router as forecasting_router
from app.api.replenishment import router as replenishment_router
from app.api.sales_processing import router as sales_processing_router
from app.api.stockout import router as stockout_router
from app.security import (
    InvalidSecurityConfiguration,
    InvalidServiceToken,
    OrganizationContextMismatch,
    verify_service_jwt,
)

BUSINESS_ROUTERS = (
    sales_processing_router,
    forecasting_router,
    stockout_router,
    replenishment_router,
)
app = FastAPI(title="Inventix AI Service")
MAX_BUSINESS_REQUEST_BODY_BYTES = 16 * 1024 * 1024


class BusinessRequestBodyLimitMiddleware:
    """Bound business JSON bodies before FastAPI/Pydantic materializes them."""

    def __init__(self, app, max_body_bytes: int = MAX_BUSINESS_REQUEST_BODY_BYTES):
        self.app = app
        self.max_body_bytes = max_body_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "").rstrip("/") or "/"
        if not any(
            path == router.prefix or path.startswith(f"{router.prefix}/")
            for router in BUSINESS_ROUTERS
        ):
            await self.app(scope, receive, send)
            return

        headers = {key.lower(): value for key, value in scope.get("headers", [])}
        content_length = headers.get(b"content-length")
        if content_length is not None:
            try:
                declared_length = int(content_length)
            except ValueError:
                declared_length = -1
            if declared_length > self.max_body_bytes:
                await self._reject(send)
                return

        bytes_received = 0
        response_started = False

        async def tracked_receive():
            nonlocal bytes_received
            message = await receive()
            if message["type"] == "http.request":
                bytes_received += len(message.get("body", b""))
                if bytes_received > self.max_body_bytes:
                    raise _RequestBodyTooLarge
            return message

        async def tracked_send(message):
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, tracked_receive, tracked_send)
        except _RequestBodyTooLarge:
            if not response_started:
                await self._reject(send)

    async def _reject(self, send):
        body = b'{"detail":"Request body exceeds the 16 MiB limit"}'
        await send({
            "type": "http.response.start",
            "status": 413,
            "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
        })
        await send({"type": "http.response.body", "body": body})


class _RequestBodyTooLarge(Exception):
    pass


@app.middleware("http")
async def contain_business_access(request: Request, call_next):
    path = request.url.path.rstrip("/") or "/"
    if any(
        path == router.prefix or path.startswith(f"{router.prefix}/")
        for router in BUSINESS_ROUTERS
    ):
        try:
            request.state.organization_id = verify_service_jwt(
                request.headers.get("authorization"),
                request.headers.get("x-organization-id"),
            )
        except InvalidSecurityConfiguration:
            return JSONResponse(status_code=503, content={"detail": "Service authentication unavailable"})
        except OrganizationContextMismatch:
            return JSONResponse(status_code=403, content={"detail": "Organization context forbidden"})
        except InvalidServiceToken:
            return JSONResponse(status_code=401, content={"detail": "Invalid service authentication"})
    return await call_next(request)


for business_router in BUSINESS_ROUTERS:
    app.include_router(business_router)

# The size boundary wraps routing/auth middleware so known and unknown business
# paths are bounded before application JSON parsing. It does not affect /health.
app.add_middleware(BusinessRequestBodyLimitMiddleware)


@app.get("/health")
def health_check():
    return {"status": "ok", "service": "inventix-ai-service"}
