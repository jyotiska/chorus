from __future__ import annotations
from contextlib import asynccontextmanager
import os
from pathlib import Path
import re
from typing import AsyncIterator
from uuid import uuid4
from fastapi import FastAPI, Request
from dotenv import load_dotenv

load_dotenv()
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.exceptions import HTTPException as HTTPError
from starlette.middleware.base import RequestResponseEndpoint
from starlette.responses import Response
from chorus.contracts import APIError
from chorus.llm.transport import ModelCall
from chorus.llm.providers import ProviderRouter
from chorus.routers.api import router
from chorus.services.catalog import load_catalog
from chorus.services.errors import ChorusError
from chorus.services.sessions import SessionService
from chorus.storage import Store
from chorus.harness.service import HarnessService
from chorus.harness.routes import router as harness_router
from chorus.runtime.service import RuntimeService


def create_app(database: str | None = None, call: ModelCall | None = None, *, pacing: float | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        store = Store(database or os.getenv("CHORUS_DB", str(Path.home() / ".local/share/chorus/sessions.sqlite3")))
        catalog = load_catalog()
        app.state.service = SessionService(store, catalog, call or ProviderRouter(catalog), pacing=pacing if pacing is not None else float(os.getenv("CHORUS_PACING", "1.8")))
        app.state.legacy_writes = call is not None or os.getenv("CHORUS_ENABLE_LEGACY_WRITES") == "1"
        app.state.harness = HarnessService(store, call)
        app.state.runtime = RuntimeService(app.state.harness)
        app.state.harness.experiments.inbox_smoke = app.state.runtime.inbox_smoke
        app.state.harness.experiments.notion_smoke = app.state.runtime.notion_smoke
        app.state.harness.experiments.startup_smoke = app.state.runtime.startup_smoke
        app.state.harness.experiments.typeform_smoke = app.state.runtime.typeform_smoke
        app.state.harness.experiments.linear_smoke = app.state.runtime.linear_smoke
        app.state.harness.experiments.webapp_smoke = app.state.runtime.webapp_smoke
        try:
            yield
        finally:
            await app.state.runtime.close()
            await app.state.harness.close()
            await app.state.service.close()
            store.close()
    app = FastAPI(title="Chorus Platform", version="1.0.0", lifespan=lifespan, responses={400: {"model": APIError}, 409: {"model": APIError}, 502: {"model": APIError}})
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "[::1]", "testserver"])
    allowed = {"http://localhost:43188", "http://127.0.0.1:43188", "http://localhost:43189", "http://127.0.0.1:43189", "http://localhost:43187", "http://127.0.0.1:43187"}
    allowed.update(x.strip() for x in os.getenv("CHORUS_ALLOWED_ORIGINS", "").split(",") if x.strip())
    preview_route = re.compile(r"^/api/v2/sessions/[a-z0-9][a-z0-9-]{0,79}/preview/(?:[a-f0-9]{40}|[a-f0-9]{64})/.+")
    @app.middleware("http")
    async def request_context(request: Request, next_handler: RequestResponseEndpoint) -> Response:
        request.state.request_id = str(uuid4())
        origin = request.headers.get("origin")
        preview_read = request.method in {"GET", "HEAD"} and preview_route.fullmatch(request.url.path) is not None
        if origin and origin not in allowed and not preview_read:
            return JSONResponse(APIError(error="Origin is not allowed.", code="FORBIDDEN", requestId=request.state.request_id).model_dump(), status_code=403)
        response = await next_handler(request)
        response.headers["X-Request-ID"] = request.state.request_id
        return response
    @app.exception_handler(ChorusError)
    async def platform_error(request: Request, error: ChorusError) -> JSONResponse:
        return JSONResponse(APIError(error=str(error), code=error.code, requestId=request.state.request_id).model_dump(), status_code=error.status)
    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, error: RequestValidationError) -> JSONResponse:
        return JSONResponse(APIError(error="The request is incomplete or invalid.", code="INVALID_REQUEST", requestId=request.state.request_id).model_dump(), status_code=400)
    @app.exception_handler(HTTPError)
    async def http_error(request: Request, error: HTTPError) -> JSONResponse:
        return JSONResponse(APIError(error=str(error.detail), code="NOT_FOUND" if error.status_code == 404 else "INVALID_REQUEST", requestId=request.state.request_id).model_dump(), status_code=error.status_code)
    @app.exception_handler(Exception)
    async def internal_error(request: Request, error: Exception) -> JSONResponse:
        return JSONResponse(APIError(error="Chorus could not complete this request.", code="GENERATION_FAILED", requestId=request.state.request_id).model_dump(), status_code=500)
    @app.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok", "service": "chorus"}
    app.include_router(router)
    app.include_router(harness_router)
    return app


app = create_app()
