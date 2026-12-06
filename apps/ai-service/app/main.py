import hmac
import threading
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Annotated
from uuid import UUID

import structlog
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from app.config import Settings, get_settings
from app.executor import ReadOnlyExecutor
from app.llm import OpenAIClient
from app.logging_setup import configure_logging
from app.models import (
    ErrorCode,
    QueryError,
    QueryRequest,
    QueryResponse,
    SchemaInfoResponse,
    SchemaSyncRequest,
    SchemaSyncResponse,
    SchemaVersionOut,
)
from app.pipeline import QueryPipeline
from app.prompts import PromptRegistry
from app.schema.embeddings import (
    LOCAL_DEFAULT_MODEL,
    OPENAI_DEFAULT_MODEL,
    Embedder,
    LocalEmbedder,
    OpenAIEmbedder,
)
from app.schema.retriever import SchemaRetriever
from app.schema.store import SchemaStore, SchemaVersion
from app.schema.sync import SchemaSyncService
from app.schema.watcher import SchemaChangeWatcher

log = structlog.get_logger(__name__)


@dataclass
class Services:
    pipeline: QueryPipeline
    executor: ReadOnlyExecutor
    store: SchemaStore | None
    sync: SchemaSyncService | None
    embedder: Embedder | None = None
    watcher: SchemaChangeWatcher | None = None


def build_embedder(settings: Settings) -> Embedder | None:
    if settings.embedding_provider == "local":
        return LocalEmbedder(
            model=settings.embedding_model or LOCAL_DEFAULT_MODEL,
            cache_dir=settings.embedding_cache_dir,
        )
    if not settings.openai_api_key:
        return None
    return OpenAIEmbedder(
        api_key=settings.openai_api_key.get_secret_value(),
        model=settings.embedding_model or OPENAI_DEFAULT_MODEL,
        timeout_s=settings.openai_timeout_s,
        base_url=settings.openai_base_url,
    )


def build_services(settings: Settings) -> Services:
    executor = ReadOnlyExecutor(
        {k: v.get_secret_value() for k, v in settings.database_urls.items()},
        timeout_ms=settings.query_timeout_ms,
        max_rows=settings.query_max_rows,
    )
    store = SchemaStore(settings.rag_database_url.get_secret_value())
    prompts = PromptRegistry(settings.prompts_dir, settings.prompt_version)
    # Fail fast on a broken prompt file rather than on the first request.
    prompts.get("sql_generation")
    prompts.get("result_explanation")

    llm: OpenAIClient | None = None
    if settings.openai_api_key:
        llm = OpenAIClient(
            api_key=settings.openai_api_key.get_secret_value(),
            model=settings.openai_model,
            temperature=settings.openai_temperature,
            timeout_s=settings.openai_timeout_s,
            prompts=prompts,
            base_url=settings.openai_base_url,
        )
    else:
        log.warning("llm.not_configured", hint="set OPENAI_API_KEY")

    embedder = build_embedder(settings)
    sync: SchemaSyncService | None = None
    retriever: SchemaRetriever | None = None
    if embedder is not None:
        sync = SchemaSyncService(
            executor=executor, store=store, embedder=embedder, knowledge_dir=settings.knowledge_dir
        )
        retriever = SchemaRetriever(
            store=store,
            embedder=embedder,
            sync=sync,
            top_tables=settings.retrieval_top_tables,
            max_tables=settings.retrieval_max_tables,
            glossary_terms=settings.retrieval_glossary_terms,
        )
    else:
        log.warning(
            "embeddings.not_configured", hint="set OPENAI_API_KEY or EMBEDDING_PROVIDER=local"
        )

    pipeline = QueryPipeline(
        llm=llm,
        retriever=retriever,
        executor=executor,
        max_rows=settings.query_max_rows,
        explanation_sample_rows=settings.explanation_sample_rows,
        model_name=settings.openai_model,
        prompt_version=settings.prompt_version,
    )
    watcher: SchemaChangeWatcher | None = None
    if sync is not None and settings.schema_watch_enabled:
        watcher = SchemaChangeWatcher(
            database_urls={k: v.get_secret_value() for k, v in settings.database_urls.items()},
            tenants_for=store.tenants_with_index,
            sync=sync,
            debounce_s=settings.schema_watch_debounce_ms / 1000,
        )
    return Services(
        pipeline=pipeline,
        executor=executor,
        store=store,
        sync=sync,
        embedder=embedder,
        watcher=watcher,
    )


def _warm_up(embedder: LocalEmbedder) -> None:
    try:
        embedder.warm_up()
        log.info("embeddings.ready", model=embedder.model_name, dimensions=embedder.dimensions)
    except Exception as exc:  # retried lazily on first use
        log.error("embeddings.warm_up_failed", error=type(exc).__name__, detail=str(exc)[:200])


def version_out(v: SchemaVersion) -> SchemaVersionOut:
    return SchemaVersionOut(
        version_id=v.id,
        version=v.version,
        status=v.status,
        fingerprint=v.fingerprint,
        embedding_model=v.embedding_model,
        document_count=v.document_count,
        created_at=v.created_at,
        activated_at=v.activated_at,
        sync_trigger=v.sync_trigger,
    )


def create_app(settings: Settings | None = None, services: Services | None = None) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)
    svc = services or build_services(settings)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        svc.executor.open()
        if svc.store:
            svc.store.open()
        if isinstance(svc.embedder, LocalEmbedder):
            # Download/load the model in the background so the first question
            # does not pay for it; requests wait on the same lock if it is early.
            threading.Thread(target=_warm_up, args=(svc.embedder,), daemon=True).start()
        if svc.watcher:
            svc.watcher.start()
        yield
        if svc.watcher:
            svc.watcher.stop()
        if svc.store:
            svc.store.close()
        svc.executor.close()

    app = FastAPI(
        title="QueryPilot AI Service",
        version="0.2.2",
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

    internal = [Depends(require_internal_token)]

    # Sync handlers: FastAPI runs them in a worker thread, so the blocking LLM and
    # psycopg calls do not stall the event loop.
    @app.post("/internal/v1/query", dependencies=internal, response_model=QueryResponse)
    def run_query(body: QueryRequest) -> QueryResponse:
        structlog.contextvars.bind_contextvars(
            tenant_id=str(body.tenant_id), user_id=str(body.user_id), database_id=body.database_id
        )
        log.info("query.received", question_length=len(body.question))
        return svc.pipeline.run(body)

    @app.post("/internal/v1/schema/sync", dependencies=internal, response_model=SchemaSyncResponse)
    def sync_schema(body: SchemaSyncRequest) -> SchemaSyncResponse:
        structlog.contextvars.bind_contextvars(
            tenant_id=str(body.tenant_id), database_id=body.database_id
        )
        if svc.sync is None:
            return SchemaSyncResponse(
                status="failed",
                error=QueryError(
                    code=ErrorCode.LLM_NOT_CONFIGURED,
                    message="No embedding provider is configured "
                    "(set OPENAI_API_KEY or EMBEDDING_PROVIDER=local).",
                ),
            )
        if not svc.executor.has_database(body.database_id):
            return SchemaSyncResponse(
                status="failed",
                error=QueryError(
                    code=ErrorCode.DATABASE_NOT_CONFIGURED, message="Unknown database."
                ),
            )
        try:
            result = svc.sync.sync(body.tenant_id, body.database_id, force=body.force)
        except Exception as exc:
            log.error("schema.sync_failed", error=type(exc).__name__, detail=str(exc)[:200])
            return SchemaSyncResponse(
                status="failed",
                error=QueryError(
                    code=ErrorCode.SCHEMA_SYNC_FAILED, message="Schema synchronization failed."
                ),
            )
        return SchemaSyncResponse(
            status=result.status,
            version=version_out(result.version),
            duration_ms=result.duration_ms,
        )

    @app.get("/internal/v1/schema", dependencies=internal, response_model=SchemaInfoResponse)
    def get_schema(
        tenant_id: Annotated[UUID, Query()],
        database_id: Annotated[str, Query(pattern=r"^[a-z0-9][a-z0-9-]{0,62}$")],
    ) -> SchemaInfoResponse:
        if svc.store is None:
            raise HTTPException(status_code=404, detail="schema not indexed")
        versions = svc.store.list_versions(tenant_id, database_id)
        active = next((v for v in versions if v.status == "active"), None)
        if active is None:
            raise HTTPException(status_code=404, detail="schema not indexed")
        return SchemaInfoResponse(
            active=version_out(active),
            tables=active.metadata.tables,
            relationships=[str(fk) for fk in active.metadata.foreign_keys],
            glossary_terms=[g.term for g in active.metadata.glossary],
            glossary_warnings=[
                f"Glossary term '{g.term}' declares unknown table(s): {', '.join(g.missing_tables)}"
                for g in active.metadata.glossary
                if g.missing_tables
            ],
            versions=[version_out(v) for v in versions],
        )

    return app
