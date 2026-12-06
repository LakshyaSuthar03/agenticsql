import pytest

from app.sql_guard import UnsafeSqlError, prepare_sql


@pytest.mark.parametrize(
    ("sql", "expected"),
    [
        ("SELECT 1", "SELECT 1"),
        ("  select * from orders;  ", "select * from orders"),
        ("WITH x AS (SELECT 1) SELECT * FROM x;;", "WITH x AS (SELECT 1) SELECT * FROM x"),
        ("-- top products\nSELECT 1", "-- top products\nSELECT 1"),
        ("/* c */ SELECT 1", "/* c */ SELECT 1"),
    ],
)
def test_accepts_single_select(sql: str, expected: str) -> None:
    assert prepare_sql(sql) == expected


@pytest.mark.parametrize(
    "sql",
    [
        "",
        "   ;",
        "DELETE FROM orders",
        "UPDATE orders SET status = 'x'",
        "SELECT 1; DROP TABLE orders",
        "DROP TABLE orders",
        "selectx 1",
        "EXPLAIN ANALYZE SELECT 1",
        "SELECT '" + "a" * 20_001 + "'",
    ],
)
def test_rejects_non_select(sql: str) -> None:
    with pytest.raises(UnsafeSqlError):
        prepare_sql(sql)
