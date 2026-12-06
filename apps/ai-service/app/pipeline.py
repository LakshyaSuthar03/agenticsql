import structlog

from app.charts import suggest_chart
from app.executor import ExecutionError, ReadOnlyExecutor, to_json_rows
from app.knowledge import KnowledgeStore
from app.llm import LLMClient, LLMError
from app.models import ErrorCode, QueryError, QueryRequest, QueryResponse, TokenUsage
from app.sql_guard import UnsafeSqlError, prepare_sql

log = structlog.get_logger(__name__)


class QueryPipeline:
    """v0.1 linear pipeline: generate SQL -> pre-check -> execute -> chart -> explain.

    Replaced by a LangGraph workflow in v0.4.
    """

    def __init__(
        self,
        *,
        llm: LLMClient | None,
        executor: ReadOnlyExecutor,
        knowledge: KnowledgeStore,
        max_rows: int,
        explanation_sample_rows: int,
        model_name: str,
        prompt_version: str,
    ) -> None:
        self._llm = llm
        self._executor = executor
        self._knowledge = knowledge
        self._max_rows = max_rows
        self._sample_rows = explanation_sample_rows
        self._model_name = model_name
        self._prompt_version = prompt_version

    def run(self, request: QueryRequest) -> QueryResponse:
        usage = TokenUsage()
        sql: str | None = None

        def failed(code: ErrorCode, message: str) -> QueryResponse:
            log.info("query.failed", error_code=code.value, token_usage=usage.total_tokens)
            return QueryResponse(
                status="failed",
                sql=sql,
                prompt_version=self._prompt_version,
                model=self._model_name,
                token_usage=usage,
                error=QueryError(code=code, message=message),
            )

        if self._llm is None:
            return failed(ErrorCode.LLM_NOT_CONFIGURED, "The LLM provider is not configured.")
        knowledge = self._knowledge.get(request.database_id)
        if knowledge is None or not self._executor.has_database(request.database_id):
            return failed(ErrorCode.DATABASE_NOT_CONFIGURED, "Unknown database.")

        try:
            generation, gen_usage = self._llm.generate_sql(
                question=request.question,
                schema=knowledge.schema,
                glossary=knowledge.glossary,
                max_rows=self._max_rows,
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
        )
