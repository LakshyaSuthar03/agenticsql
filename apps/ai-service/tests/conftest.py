import os
from typing import Any

import pytest

from app.config import REPO_ROOT
from app.executor import ExecutionError, ExecutionResult
from app.knowledge import KnowledgeStore
from app.llm import LLMError
from app.models import ErrorCode, SqlGeneration, TokenUsage
from app.pipeline import QueryPipeline

TOKEN = "test-internal-token-1234567890"


class FakeLLM:
    model_name = "fake-model"
    prompt_version = "v1"

    def __init__(
        self,
        generation: SqlGeneration | None = None,
        *,
        fail_generate: bool = False,
        fail_explain: bool = False,
    ) -> None:
        self.generation = generation or SqlGeneration(
            answerable=True, sql="SELECT 1 AS n", reason=""
        )
        self.fail_generate = fail_generate
        self.fail_explain = fail_explain
        self.explain_calls: list[dict[str, Any]] = []

    def generate_sql(self, **_: Any) -> tuple[SqlGeneration, TokenUsage]:
        if self.fail_generate:
            raise LLMError("boom")
        return self.generation, TokenUsage(input_tokens=100, output_tokens=20, total_tokens=120)

    def explain(self, **kwargs: Any) -> tuple[str, TokenUsage]:
        self.explain_calls.append(kwargs)
        if self.fail_explain:
            raise LLMError("boom")
        return "Explained.", TokenUsage(input_tokens=50, output_tokens=10, total_tokens=60)


class FakeExecutor:
    def __init__(
        self,
        result: ExecutionResult | None = None,
        error: ExecutionError | None = None,
    ) -> None:
        self.result = result or ExecutionResult(
            columns=["category", "revenue"],
            rows=[["Books", 10.5], ["Toys", 7]],
            row_count=2,
            truncated=False,
            execution_time_ms=3,
        )
        self.error = error
        self.executed: list[str] = []

    def open(self) -> None: ...
    def close(self) -> None: ...

    def has_database(self, database_id: str) -> bool:
        return database_id == "demo-db"

    def execute(self, database_id: str, sql: str) -> ExecutionResult:
        self.executed.append(sql)
        if self.error:
            raise self.error
        return self.result


def make_pipeline(llm: FakeLLM | None, executor: FakeExecutor) -> QueryPipeline:
    return QueryPipeline(
        llm=llm,
        executor=executor,  # type: ignore[arg-type]
        knowledge=KnowledgeStore(REPO_ROOT / "knowledge"),
        max_rows=500,
        explanation_sample_rows=20,
        model_name="fake-model",
        prompt_version="v1",
    )


@pytest.fixture
def readonly_url() -> str:
    url = os.environ.get("TEST_READONLY_DATABASE_URL")
    if not url:
        pytest.skip("TEST_READONLY_DATABASE_URL not set (start docker compose postgres)")
    return url


__all__ = ["TOKEN", "ErrorCode", "ExecutionError", "FakeExecutor", "FakeLLM", "make_pipeline"]
