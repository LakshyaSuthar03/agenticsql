import hashlib
import math
import os
import re
import uuid
from typing import Any

import pytest

from app.executor import ExecutionError, ExecutionResult
from app.llm import LLMError, LLMRateLimitError
from app.models import ErrorCode, SqlGeneration, TokenUsage
from app.pipeline import QueryPipeline
from app.schema.models import ForeignKey, GlossaryTerm
from app.schema.retriever import RetrievedTable, SchemaContext

TOKEN = "test-internal-token-1234567890"


class FakeLLM:
    model_name = "fake-model"
    prompt_version = "v2"

    def __init__(
        self,
        generation: SqlGeneration | None = None,
        *,
        fail_generate: bool = False,
        fail_explain: bool = False,
        rate_limited: bool = False,
    ) -> None:
        self.rate_limited = rate_limited
        self.generation = generation or SqlGeneration(
            answerable=True, sql="SELECT 1 AS n", reason=""
        )
        self.fail_generate = fail_generate
        self.fail_explain = fail_explain
        self.generate_calls: list[dict[str, Any]] = []
        self.explain_calls: list[dict[str, Any]] = []

    def generate_sql(self, **kwargs: Any) -> tuple[SqlGeneration, TokenUsage]:
        self.generate_calls.append(kwargs)
        if self.rate_limited:
            raise LLMRateLimitError("sql generation rate limited")
        if self.fail_generate:
            raise LLMError("boom")
        return self.generation, TokenUsage(input_tokens=100, output_tokens=20, total_tokens=120)

    def explain(self, **kwargs: Any) -> tuple[str, TokenUsage]:
        self.explain_calls.append(kwargs)
        if self.fail_explain:
            raise LLMError("boom")
        return "Explained.", TokenUsage(input_tokens=50, output_tokens=10, total_tokens=60)


VERSION_ID = uuid.UUID(int=7)


class FakeRetriever:
    def __init__(self, fail: bool = False) -> None:
        self.fail = fail
        self.calls: list[dict[str, Any]] = []

    def retrieve(self, **kwargs: Any) -> SchemaContext:
        self.calls.append(kwargs)
        if self.fail:
            raise RuntimeError("embedding API down")
        return SchemaContext(
            version_id=VERSION_ID,
            version=3,
            tables=[
                RetrievedTable("categories", "semantic", 0.61),
                RetrievedTable("products", "relationship", None),
            ],
            glossary=[GlossaryTerm(term="Revenue", definition="completed orders", tables=[])],
            relationships=[
                ForeignKey(
                    table="products", column="category_id", ref_table="categories", ref_column="id"
                )
            ],
            schema_text="Table categories\n  id integer",
            glossary_text="## Revenue\ncompleted orders",
        )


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


def make_pipeline(
    llm: FakeLLM | None, executor: FakeExecutor, retriever: FakeRetriever | None = None
) -> QueryPipeline:
    return QueryPipeline(
        llm=llm,
        retriever=retriever if retriever is not None else FakeRetriever(),
        executor=executor,  # type: ignore[arg-type]
        max_rows=500,
        explanation_sample_rows=20,
        model_name="fake-model",
        prompt_version="v2",
    )


class HashEmbedder:
    """Deterministic lexical embedder (same idea as scripts/mock-llm)."""

    model_name = "hash-embedder"

    def __init__(self, dimensions: int = 1536) -> None:
        self.dimensions = dimensions
        self.calls = 0

    def _embed(self, text: str) -> list[float]:
        vector = [0.0] * self.dimensions
        for word in re.findall(r"[a-z]+", text.lower()):
            for suffix, repl in (("ies", "y"), ("es", ""), ("s", "")):
                if word.endswith(suffix) and len(word) - len(suffix) >= 3:
                    word = word[: -len(suffix)] + repl
                    break
            digest = hashlib.sha256(word.encode()).digest()
            vector[int.from_bytes(digest[:4], "little") % self.dimensions] += 1.0
        norm = math.sqrt(sum(x * x for x in vector)) or 1.0
        return [x / norm for x in vector]

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        self.calls += 1
        return [self._embed(t) for t in texts]

    def embed_query(self, text: str) -> list[float]:
        return self._embed(text)


@pytest.fixture
def readonly_url() -> str:
    url = os.environ.get("TEST_READONLY_DATABASE_URL")
    if not url:
        pytest.skip("TEST_READONLY_DATABASE_URL not set (start docker compose postgres)")
    return url


__all__ = [
    "TOKEN",
    "ErrorCode",
    "ExecutionError",
    "FakeExecutor",
    "FakeLLM",
    "FakeRetriever",
    "HashEmbedder",
    "make_pipeline",
]
