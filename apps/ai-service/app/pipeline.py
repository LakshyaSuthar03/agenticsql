from typing import Protocol
from uuid import UUID

import structlog

from app.charts import suggest_chart
from app.executor import ExecutionError, ReadOnlyExecutor, to_json_rows
from app.llm import LLMClient, LLMError, LLMRateLimitError
from app.models import (
    ErrorCode,
    QueryError,
    QueryRequest,
    QueryResponse,
    RetrievedTableOut,
    SchemaContextOut,
    TokenUsage,
)
from app.schema.retriever import SchemaContext
from app.sql_guard import UnsafeSqlError, prepare_sql

log = structlog.get_logger(__name__)


class Retriever(Protocol):
    def retrieve(self, *, question: str, tenant_id: UUID, database_id: str) -> SchemaContext: ...


def context_out(ctx: SchemaContext) -> SchemaContextOut:
    return SchemaContextOut(
        schema_version_id=ctx.version_id,
        schema_version=ctx.version,
        tables=[RetrievedTableOut(name=t.name, reason=t.reason, score=t.score) for t in ctx.tables],
        glossary_terms=[g.term for g in ctx.glossary],
        relationships=[str(fk) for fk in ctx.relationships],
    )


class QueryPipeline:
    """v0.2 linear pipeline: retrieve schema -> generate SQL -> pre-check -> execute
    -> chart -> explain. Replaced by a LangGraph workflow in v0.4.
    """

    def __init__(
        self,
        *,
        llm: LLMClient | None,
        retriever: Retriever | None,
        executor: ReadOnlyExecutor,
        max_rows: int,
        explanation_sample_rows: int,
        model_name: str,
        prompt_version: str,
    ) -> None:
        self._llm = llm
        self._retriever = retriever
        self._executor = executor
        self._max_rows = max_rows
        self._sample_rows = explanation_sample_rows
        self._model_name = model_name
        self._prompt_version = prompt_version

    def run(self, request: QueryRequest) -> QueryResponse:
        usage = TokenUsage()
        sql: str | None = None
        context: SchemaContextOut | None = None

        def failed(code: ErrorCode, message: str) -> QueryResponse:
            log.info("query.failed", error_code=code.value, token_usage=usage.total_tokens)
            return QueryResponse(
                status="failed",
                sql=sql,
                prompt_version=self._prompt_version,
                model=self._model_name,
                token_usage=usage,
                schema_context=context,
                error=QueryError(code=code, message=message),
            )

        if self._llm is None or self._retriever is None:
            return failed(ErrorCode.LLM_NOT_CONFIGURED, "The LLM provider is not configured.")
        if not self._executor.has_database(request.database_id):
            return failed(ErrorCode.DATABASE_NOT_CONFIGURED, "Unknown database.")

        try:
            schema = self._retriever.retrieve(
                question=request.question,
                tenant_id=request.tenant_id,
                database_id=request.database_id,
            )
        except Exception as exc:  # embedding API, index store or metadata extraction
            log.error("schema.retrieval_failed", error=type(exc).__name__, detail=str(exc)[:200])
            return failed(
                ErrorCode.SCHEMA_RETRIEVAL_FAILED, "Could not load the database schema context."
            )
        context = context_out(schema)
        log.info(
            "schema.retrieved",
            schema_version=schema.version,
            tables=[t.name for t in schema.tables],
            glossary=[g.term for g in schema.glossary],
        )

        try:
            generation, gen_usage = self._llm.generate_sql(
                question=request.question,
                schema=schema.schema_text,
                glossary=schema.glossary_text,
                max_rows=self._max_rows,
            )
        except LLMRateLimitError as exc:
            log.warning("llm.rate_limited", error=str(exc))
            return failed(
                ErrorCode.LLM_RATE_LIMITED,
                "The LLM provider is rate-limiting requests. Wait a minute and try again.",
            )
        except LLMError as exc:
            log.error("llm.generate_failed", error=str(exc))
            return failed(
                ErrorCode.SQL_GENERATION_FAILED, "Could not generate SQL for this question."
            )
        usage += gen_usage

        if not generation.answerable or not generation.sql.strip():
            reason = (
                generation.reason.strip()[:300]
                or "The question cannot be answered from this database."
            )
            return failed(ErrorCode.QUESTION_NOT_ANSWERABLE, reason)

        sql = generation.sql.strip()
        log.debug("sql.generated", sql=sql)
        try:
            sql = prepare_sql(sql)
        except UnsafeSqlError as exc:
            return failed(ErrorCode.UNSAFE_SQL, f"Generated SQL was rejected: {exc}.")

        try:
            result = self._executor.execute(request.database_id, sql)
        except ExecutionError as exc:
            return failed(exc.code, exc.message)

        rows = to_json_rows(result.rows)
        chart = suggest_chart(result.columns, result.rows)

        explanation: str | None = None
        try:
            explanation, explain_usage = self._llm.explain(
                question=request.question,
                columns=result.columns,
                rows=rows[: self._sample_rows],
                row_count=result.row_count,
                truncated=result.truncated,
            )
            usage += explain_usage
        except LLMError as exc:
            # The data is still useful without a narrative.
            log.warning("llm.explain_failed", error=str(exc))

        log.info(
            "query.completed",
            row_count=result.row_count,
            truncated=result.truncated,
            execution_time_ms=result.execution_time_ms,
            chart_type=chart.type,
            token_usage=usage.total_tokens,
        )
        return QueryResponse(
            status="completed",
            sql=sql,
            columns=result.columns,
            rows=rows,
            row_count=result.row_count,
            truncated=result.truncated,
            explanation=explanation,
            chart=chart,
            execution_time_ms=result.execution_time_ms,
            prompt_version=self._prompt_version,
            model=self._model_name,
            token_usage=usage,
            schema_context=context,
        )
