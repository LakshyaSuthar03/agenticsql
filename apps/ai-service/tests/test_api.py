import uuid

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.executor import ExecutionError, ExecutionResult
from app.main import Services, create_app
from app.models import ErrorCode, SqlGeneration
from tests.conftest import TOKEN, VERSION_ID, FakeExecutor, FakeLLM, FakeRetriever, make_pipeline

BODY = {
    "request_id": "req-1",
    "tenant_id": str(uuid.uuid4()),
    "user_id": str(uuid.uuid4()),
    "database_id": "demo-db",
    "question": "Revenue by category",
}


def client_for(
    llm: FakeLLM | None,
    executor: FakeExecutor | None = None,
    retriever: FakeRetriever | None = None,
) -> TestClient:
    executor = executor or FakeExecutor()
    settings = Settings(ai_service_token=TOKEN, rag_database_url="postgresql://unused")  # type: ignore[arg-type]
    services = Services(
        pipeline=make_pipeline(llm, executor, retriever),
        executor=executor,  # type: ignore[arg-type]
        store=None,
        sync=None,
    )
    return TestClient(create_app(settings=settings, services=services))


def post(client: TestClient, body: dict[str, object] | None = None, token: str | None = TOKEN):
    headers = {"x-internal-token": token} if token else {}
    return client.post("/internal/v1/query", json=body or BODY, headers=headers)


def test_health_needs_no_token() -> None:
    assert client_for(FakeLLM()).get("/health").json() == {"status": "ok"}


@pytest.mark.parametrize("token", [None, "wrong-token"])
def test_rejects_missing_or_wrong_token(token: str | None) -> None:
    assert post(client_for(FakeLLM()), token=token).status_code == 401


def test_rejects_invalid_body() -> None:
    client = client_for(FakeLLM())
    assert post(client, {**BODY, "question": "x"}).status_code == 422
    assert post(client, {**BODY, "tenant_id": "not-a-uuid"}).status_code == 422
    assert post(client, {**BODY, "extra": 1}).status_code == 422


def test_happy_path() -> None:
    llm, executor = FakeLLM(), FakeExecutor()
    data = post(client_for(llm, executor)).json()
    assert data["status"] == "completed"
    assert data["sql"] == "SELECT 1 AS n"
    assert data["columns"] == ["category", "revenue"]
    assert data["rows"] == [["Books", 10.5], ["Toys", 7]]
    assert data["chart"] == {
        "type": "bar",
        "x_axis": "category",
        "y_axis": "revenue",
        "series_key": None,
    }
    assert data["explanation"] == "Explained."
    assert data["token_usage"]["total_tokens"] == 180
    assert data["prompt_version"] == "v2"
    assert executor.executed == ["SELECT 1 AS n"]
    assert data["schema_context"] == {
        "schema_version_id": str(VERSION_ID),
        "schema_version": 3,
        "tables": [
            {"name": "categories", "reason": "semantic", "score": 0.61},
            {"name": "products", "reason": "relationship", "score": None},
        ],
        "glossary_terms": ["Revenue"],
        "relationships": ["products.category_id -> categories.id"],
    }


def test_retrieved_context_is_what_the_llm_sees() -> None:
    llm, retriever = FakeLLM(), FakeRetriever()
    post(client_for(llm, retriever=retriever))
    assert retriever.calls[0]["question"] == "Revenue by category"
    assert retriever.calls[0]["database_id"] == "demo-db"
    assert str(retriever.calls[0]["tenant_id"]) == BODY["tenant_id"]
    assert llm.generate_calls[0]["schema"] == "Table categories\n  id integer"
    assert llm.generate_calls[0]["glossary"] == "## Revenue\ncompleted orders"


def test_retrieval_failure_is_reported_and_nothing_runs() -> None:
    llm, executor = FakeLLM(), FakeExecutor()
    data = post(client_for(llm, executor, FakeRetriever(fail=True))).json()
    assert data["error"]["code"] == ErrorCode.SCHEMA_RETRIEVAL_FAILED
    assert "embedding" not in data["error"]["message"]
    assert llm.generate_calls == [] and executor.executed == []


def test_schema_endpoints_without_index_or_llm() -> None:
    client = client_for(None)
    headers = {"x-internal-token": TOKEN}
    sync = client.post(
        "/internal/v1/schema/sync",
        json={"tenant_id": BODY["tenant_id"], "database_id": "demo-db"},
        headers=headers,
    ).json()
    assert sync["status"] == "failed"
    assert sync["error"]["code"] == ErrorCode.LLM_NOT_CONFIGURED
    got = client.get(
        "/internal/v1/schema",
        params={"tenant_id": BODY["tenant_id"], "database_id": "demo-db"},
        headers=headers,
    )
    assert got.status_code == 404
    assert (
        client.get(
            "/internal/v1/schema", params={"tenant_id": BODY["tenant_id"], "database_id": "demo-db"}
        ).status_code
        == 401
    )


def test_llm_not_configured() -> None:
    data = post(client_for(None)).json()
    assert data["status"] == "failed"
    assert data["error"]["code"] == ErrorCode.LLM_NOT_CONFIGURED


def test_unknown_database() -> None:
    data = post(client_for(FakeLLM()), {**BODY, "database_id": "other-db"}).json()
    assert data["error"]["code"] == ErrorCode.DATABASE_NOT_CONFIGURED


def test_generation_failure() -> None:
    data = post(client_for(FakeLLM(fail_generate=True))).json()
    assert data["error"]["code"] == ErrorCode.SQL_GENERATION_FAILED
    assert "boom" not in data["error"]["message"]


def test_rate_limit_has_its_own_code() -> None:
    data = post(client_for(FakeLLM(rate_limited=True))).json()
    assert data["error"]["code"] == ErrorCode.LLM_RATE_LIMITED
    assert "Wait a minute" in data["error"]["message"]


def test_rate_limit_error_mapping() -> None:
    import httpx
    import openai

    from app.llm import LLMRateLimitError, _call_error

    response = httpx.Response(429, request=httpx.Request("POST", "https://x/v1/chat/completions"))
    limited = openai.RateLimitError("slow down", response=response, body=None)
    assert isinstance(_call_error("sql generation", limited), LLMRateLimitError)
    assert not isinstance(_call_error("sql generation", ValueError()), LLMRateLimitError)


def test_unanswerable_question() -> None:
    llm = FakeLLM(SqlGeneration(answerable=False, sql="", reason="No weather data."))
    executor = FakeExecutor()
    data = post(client_for(llm, executor)).json()
    assert data["error"] == {"code": "QUESTION_NOT_ANSWERABLE", "message": "No weather data."}
    assert executor.executed == []


def test_unsafe_sql_is_never_executed() -> None:
    llm = FakeLLM(SqlGeneration(answerable=True, sql="DELETE FROM orders", reason=""))
    executor = FakeExecutor()
    data = post(client_for(llm, executor)).json()
    assert data["error"]["code"] == ErrorCode.UNSAFE_SQL
    assert data["sql"] == "DELETE FROM orders"
    assert executor.executed == []


def test_execution_error_is_reported_safely() -> None:
    executor = FakeExecutor(
        error=ExecutionError(ErrorCode.QUERY_TIMEOUT, "The query took longer than 5000 ms.")
    )
    data = post(client_for(FakeLLM(), executor)).json()
    assert data["status"] == "failed"
    assert data["error"]["code"] == ErrorCode.QUERY_TIMEOUT
    assert data["sql"] == "SELECT 1 AS n"


def test_explanation_failure_still_returns_results() -> None:
    data = post(client_for(FakeLLM(fail_explain=True))).json()
    assert data["status"] == "completed"
    assert data["explanation"] is None
    assert data["token_usage"]["total_tokens"] == 120


def test_explanation_gets_only_a_sample() -> None:
    llm = FakeLLM()
    executor = FakeExecutor(
        ExecutionResult(
            columns=["n"],
            rows=[[i] for i in range(100)],
            row_count=100,
            truncated=False,
            execution_time_ms=1,
        )
    )
    post(client_for(llm, executor))
    assert len(llm.explain_calls[0]["rows"]) == 20
    assert llm.explain_calls[0]["row_count"] == 100
