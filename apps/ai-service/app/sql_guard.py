"""Coarse pre-execution checks on generated SQL (v0.1).

This is NOT the security boundary. Safety in v0.1 comes from the database:
a SELECT-only role, a READ ONLY transaction, a statement timeout and a
server-side cursor (DECLARE ... CURSOR only accepts a query). These checks just
reject obviously wrong output early with a clear error. v0.3 replaces this with
SQLGlot AST validation.
"""

import re

MAX_SQL_LENGTH = 20_000
_LEADING_COMMENTS = re.compile(r"^\s*(?:(?:--[^\n]*\n)|(?:/\*.*?\*/)|\s)*", re.DOTALL)
_FIRST_KEYWORD = re.compile(r"^(select|with)\b", re.IGNORECASE)


class UnsafeSqlError(ValueError):
    pass


def prepare_sql(sql: str) -> str:
    """Return the SQL ready for execution, or raise UnsafeSqlError."""
    cleaned = sql.strip().rstrip(";").strip()
    if not cleaned:
        raise UnsafeSqlError("empty SQL")
    if len(cleaned) > MAX_SQL_LENGTH:
        raise UnsafeSqlError("SQL is too long")
    if ";" in cleaned:
        # Over-rejects a ';' inside a string literal; acceptable for generated analytics SQL.
        raise UnsafeSqlError("multiple statements are not allowed")
    body = _LEADING_COMMENTS.sub("", cleaned, count=1)
    if not _FIRST_KEYWORD.match(body):
        raise UnsafeSqlError("only SELECT queries are allowed")
    return cleaned
