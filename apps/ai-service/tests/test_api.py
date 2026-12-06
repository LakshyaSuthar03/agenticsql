import uuid

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.executor import ExecutionError, ExecutionResult
from app.main import create_app
from app.models import ErrorCode, SqlGeneration
from tests.conftest import TOKEN, FakeExecutor, FakeLLM, make_pipeline

BODY = {
    "request_id": "req-1",
    "tenant_id": str(uuid.uuid4()),
    "user_id": str(uuid.uuid4()),
    "database_id": "demo-db",
    "question": "Revenue by category",
}


def client_for(llm: FakeLLM | None, executor: FakeExecutor | None = None) -> TestClient:
    executor = executor or FakeExecutor()
    settings = Settings(ai_service_token=TOKEN)  # type: ignore[arg-type]
    app = create_app(
        settings=settings,
        pipeline=make_pipeline(llm, executor),
        executor=executor,  # type: ignore[arg-type]
    )
    return TestClient(app)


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
    assert data["prompt_version"] == "v1"
    assert executor.executed == ["SELECT 1 AS n"]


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
