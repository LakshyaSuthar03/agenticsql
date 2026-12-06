import hmac
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

import structlog
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse

from app.config import Settings, get_settings
from app.executor import ReadOnlyExecutor
from app.knowledge import KnowledgeStore
from app.llm import OpenAIClient
from app.logging_setup import configure_logging
from app.models import QueryRequest, QueryResponse
from app.pipeline import QueryPipeline
from app.prompts import PromptRegistry

log = structlog.get_logger(__name__)


def build_pipeline(settings: Settings, executor: ReadOnlyExecutor) -> QueryPipeline:
    prompts = PromptRegistry(settings.prompts_dir, settings.prompt_version)
    # Fail fast on a broken prompt file rather than on the first request.
    prompts.get("sql_generation")
    prompts.get("result_explanation")
    llm = (
        OpenAIClient(
            api_key=settings.openai_api_key.get_secret_value(),
            model=settings.openai_model,
            temperature=settings.openai_temperature,
            timeout_s=settings.openai_timeout_s,
            prompts=prompts,
            base_url=settings.openai_base_url,
        )
        if settings.openai_api_key
        else None
    )
    if llm is None:
        log.warning("llm.not_configured", hint="set OPENAI_API_KEY")
    return QueryPipeline(
        llm=llm,
        executor=executor,
        knowledge=KnowledgeStore(settings.knowledge_dir),
        max_rows=settings.query_max_rows,
        explanation_sample_rows=settings.explanation_sample_rows,
        model_name=settings.openai_model,
        prompt_version=settings.prompt_version,
    )


def create_app(
    settings: Settings | None = None,
    pipeline: QueryPipeline | None = None,
    executor: ReadOnlyExecutor | None = None,
) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)
    executor = executor or ReadOnlyExecutor(
        {k: v.get_secret_value() for k, v in settings.database_urls.items()},
        timeout_ms=settings.query_timeout_ms,
        max_rows=settings.query_max_rows,
    )
    pipeline = pipeline or build_pipeline(settings, executor)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        executor.open()
        yield
        executor.close()

    app = FastAPI(
        title="QueryPilot AI Service",
        version="0.1.0",
        lifespan=lifespan,
        # Internal service: no public docs UI.
        docs_url=None,
        redoc_url=None,
    )

    def require_internal_token(
        x_internal_token: Annotated[str | None, Header()] = None,
    ) -> None:
        expected = settings.ai_service_token.get_secret_value()
        if not x_internal_token or not hmac.compare_digest(x_internal_token, expected):
            raise HTTPException(status_code=401, detail="invalid internal token")

    @app.middleware("http")
    async def bind_request_context(request: Request, call_next):  # type: ignore[no-untyped-def]
        structlog.contextvars.clear_contextvars()
        structlog.contextvars.bind_contextvars(
            request_id=request.headers.get("x-request-id", "-"), path=request.url.path
        )
        return await call_next(request)

    @app.exception_handler(Exception)
    async def unhandled(_: Request, exc: Exception) -> JSONResponse:
        log.exception("unhandled_error", error=type(exc).__name__)
        return JSONResponse(status_code=500, content={"detail": "internal error"})

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    # Sync handler: FastAPI runs it in a worker thread, so the blocking LLM and
    # psycopg calls do not stall the event loop.
    @app.post(
        "/internal/v1/query",
        dependencies=[Depends(require_internal_token)],
        response_model=QueryResponse,
    )
    def run_query(body: QueryRequest) -> QueryResponse:
        structlog.contextvars.bind_contextvars(
            tenant_id=str(body.tenant_id), user_id=str(body.user_id), database_id=body.database_id
        )
        log.info("query.received", question_length=len(body.question))
        return pipeline.run(body)

    return app
