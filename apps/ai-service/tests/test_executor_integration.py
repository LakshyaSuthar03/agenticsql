"""Runs against the real demo database with the read-only role.

Requires TEST_READONLY_DATABASE_URL, e.g.
postgresql://qp_readonly:<pw>@127.0.0.1:5432/demo_ecommerce
"""

from collections.abc import Iterator

import pytest

from app.executor import ExecutionError, ReadOnlyExecutor
from app.models import ErrorCode


@pytest.fixture
def executor(readonly_url: str) -> Iterator[ReadOnlyExecutor]:
    ex = ReadOnlyExecutor({"demo-db": readonly_url}, timeout_ms=1000, max_rows=10)
    ex.open()
    yield ex
    ex.close()


def test_select_returns_rows(executor: ReadOnlyExecutor) -> None:
    result = executor.execute("demo-db", "SELECT count(*) AS n FROM orders")
    assert result.columns == ["n"]
    assert result.rows == [[600]]
    assert not result.truncated


def test_row_cap_truncates(executor: ReadOnlyExecutor) -> None:
    result = executor.execute("demo-db", "SELECT id FROM customers ORDER BY id")
    assert result.row_count == 10
    assert result.truncated
    assert result.rows[0] == [1]


@pytest.mark.parametrize(
    "sql",
    [
        "INSERT INTO categories (name) VALUES ('x')",
        "UPDATE orders SET status = 'cancelled'",
        "DELETE FROM payments",
        "CREATE TABLE t (x int)",
        "WITH d AS (DELETE FROM payments RETURNING *) SELECT * FROM d",
        "SELECT * FROM migrations.pgmigrations",
    ],
)
def test_writes_and_hidden_objects_are_refused(executor: ReadOnlyExecutor, sql: str) -> None:
    with pytest.raises(ExecutionError) as info:
        executor.execute("demo-db", sql)
    assert info.value.code == ErrorCode.QUERY_EXECUTION_FAILED
    # Nothing leaked from Postgres into the user-facing message.
    assert "permission" not in info.value.message


def test_timeout(executor: ReadOnlyExecutor) -> None:
    with pytest.raises(ExecutionError) as info:
        executor.execute("demo-db", "SELECT pg_sleep(3)")
    assert info.value.code == ErrorCode.QUERY_TIMEOUT


def test_bad_sql_is_generic(executor: ReadOnlyExecutor) -> None:
    with pytest.raises(ExecutionError) as info:
        executor.execute("demo-db", "SELECT no_such_column FROM orders")
    assert info.value.message == "The generated SQL could not be executed."


def test_pool_recovers_after_errors(executor: ReadOnlyExecutor) -> None:
    for _ in range(3):
        with pytest.raises(ExecutionError):
            executor.execute("demo-db", "SELECT 1/0")
    assert executor.execute("demo-db", "SELECT 1 AS one").rows == [[1]]
