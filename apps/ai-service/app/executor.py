import datetime as dt
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from uuid import UUID

import psycopg
import structlog
from psycopg import errors as pg_errors
from psycopg_pool import ConnectionPool
from pydantic import JsonValue

from app.models import ErrorCode

log = structlog.get_logger(__name__)


@dataclass(frozen=True)
class ExecutionResult:
    columns: list[str]
    rows: list[list[Any]]  # raw driver values; use to_json_rows() before returning
    row_count: int
    truncated: bool
    execution_time_ms: int


class ExecutionError(Exception):
    def __init__(self, code: ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _configure(conn: psycopg.Connection[Any]) -> None:
    # Every transaction on these connections is BEGIN READ ONLY.
    conn.read_only = True


class ReadOnlyExecutor:
    """Runs generated SQL with the read-only role, one pool per configured database."""

    def __init__(self, database_urls: dict[str, str], timeout_ms: int, max_rows: int) -> None:
        self._timeout_ms = timeout_ms
        self._max_rows = max_rows
        self._pools = {
            database_id: ConnectionPool(
                url,
                min_size=1,
                max_size=5,
                open=False,
                configure=_configure,
                check=ConnectionPool.check_connection,
                name=f"readonly-{database_id}",
            )
            for database_id, url in database_urls.items()
        }

    def open(self) -> None:
        for pool in self._pools.values():
            pool.open(wait=False)

    def close(self) -> None:
        for pool in self._pools.values():
            pool.close()

    def has_database(self, database_id: str) -> bool:
        return database_id in self._pools

    @contextmanager
    def connection(self, database_id: str) -> Iterator[psycopg.Connection[Any]]:
        """A read-only connection in an open READ ONLY transaction (metadata extraction)."""
        pool = self._pools.get(database_id)
        if pool is None:
            raise ExecutionError(ErrorCode.DATABASE_NOT_CONFIGURED, "Unknown database.")
        with pool.connection(timeout=10) as conn, conn.transaction():
            conn.execute(
                "SELECT set_config('statement_timeout', %s, true)", [f"{self._timeout_ms}ms"]
            )
            yield conn

    def execute(self, database_id: str, sql: str) -> ExecutionResult:
        pool = self._pools.get(database_id)
        if pool is None:
            raise ExecutionError(ErrorCode.DATABASE_NOT_CONFIGURED, "Unknown database.")
        try:
            with pool.connection(timeout=10) as conn, conn.transaction():
                conn.execute(
                    "SELECT set_config('statement_timeout', %s, true)", [f"{self._timeout_ms}ms"]
                )
                started = time.perf_counter()
                # A named (server-side) cursor: rows stream from the server, and
                # DECLARE ... CURSOR rejects anything that is not a query.
                with conn.cursor(name="qp_result") as cur:
                    cur.execute(sql)
                    columns = [col.name for col in cur.description or []]
                    rows = cur.fetchmany(self._max_rows + 1)
                elapsed_ms = round((time.perf_counter() - started) * 1000)
        except pg_errors.QueryCanceled as exc:
            log.warning("query.timeout", database_id=database_id, sqlstate=exc.sqlstate)
            raise ExecutionError(
                ErrorCode.QUERY_TIMEOUT,
                f"The query took longer than {self._timeout_ms} ms and was cancelled.",
            ) from exc
        except (pg_errors.InsufficientPrivilege, pg_errors.ReadOnlySqlTransaction) as exc:
            log.warning("query.forbidden", database_id=database_id, sqlstate=exc.sqlstate)
            raise ExecutionError(
                ErrorCode.QUERY_EXECUTION_FAILED,
                "The query attempted an operation that is not permitted.",
            ) from exc
        except psycopg.OperationalError as exc:
            log.error(
                "query.database_unavailable", database_id=database_id, error=type(exc).__name__
            )
            raise ExecutionError(
                ErrorCode.DATABASE_UNAVAILABLE, "The analytics database is unavailable."
            ) from exc
        except psycopg.Error as exc:
            # The primary message is logged for debugging; users get a generic message.
            log.warning(
                "query.failed",
                database_id=database_id,
                sqlstate=exc.sqlstate,
                pg_message=exc.diag.message_primary,
            )
            raise ExecutionError(
                ErrorCode.QUERY_EXECUTION_FAILED, "The generated SQL could not be executed."
            ) from exc

        truncated = len(rows) > self._max_rows
        rows = rows[: self._max_rows]
        return ExecutionResult(
            columns=columns,
            rows=[list(row) for row in rows],
            row_count=len(rows),
            truncated=truncated,
            execution_time_ms=elapsed_ms,
        )


def to_json_value(value: Any) -> JsonValue:
    if value is None or isinstance(value, bool | int | str):
        return value
    if isinstance(value, float):
        return value if value == value and abs(value) != float("inf") else None
    if isinstance(value, Decimal):
        return float(value) if value.is_finite() else None
    if isinstance(value, dt.datetime | dt.date | dt.time):
        return value.isoformat()
    if isinstance(value, dt.timedelta):
        return value.total_seconds()
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, bytes | bytearray | memoryview):
        return "<binary>"
    if isinstance(value, list | tuple):
        return [to_json_value(v) for v in value]
    if isinstance(value, dict):
        return {str(k): to_json_value(v) for k, v in value.items()}
    return str(value)


def to_json_rows(rows: list[list[Any]]) -> list[list[JsonValue]]:
    return [[to_json_value(v) for v in row] for row in rows]
