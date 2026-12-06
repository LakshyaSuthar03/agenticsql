"""End-to-end smoke test against a running stack (stdlib only).

    python3 -I scripts/e2e_smoke.py [--base-url http://localhost:8080] [--mock]

--mock   the stack runs with docker-compose.mock-llm.yml: exact SQL outcomes,
         including the deliberate failure cases, are asserted.
default  a real LLM is configured: only checks that core questions complete and
         that results have the expected shape (LLM output is not deterministic).
"""

import argparse
import json
import sys
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from typing import Any

FAILURES: list[str] = []


def call(base: str, method: str, path: str, body: Any = None, token: str | None = None):
    req = urllib.request.Request(f"{base}/api/v1{path}", method=method)
    req.add_header("content-type", "application/json")
    if token:
        req.add_header("authorization", f"Bearer {token}")
    data = json.dumps(body).encode() if body is not None else None
    try:
        with urllib.request.urlopen(req, data, timeout=120) as res:  # noqa: S310
            return res.status, json.loads(res.read())
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read() or b"{}")


def check(condition: bool, label: str) -> None:
    print(f"  {'PASS' if condition else 'FAIL'}  {label}")
    if not condition:
        FAILURES.append(label)


@dataclass
class Case:
    question: str
    status: str = "completed"
    error_code: str | None = None
    chart: str | None = None
    rows: int | None = None
    first_row: list[Any] | None = None
    mock_only: bool = False
    # Tables the schema context must include (checked against any embedding model).
    tables: tuple[str, ...] = ()


CASES = [
    Case("What is the total revenue and average order value?", chart="metric", rows=1),
    Case("Show monthly revenue for 2026", chart="line", rows=11),
    Case("Show monthly revenue by category for 2026", chart="line", tables=("categories", "products", "order_items", "orders")),
    Case("Top 5 products by revenue", chart="bar", rows=5, tables=("products", "order_items", "orders")),
    Case("Revenue by category", chart="bar", rows=8, tables=("categories", "products", "order_items", "orders")),
    Case("How many orders are in each status?", chart="bar", rows=6, tables=("orders",)),
    Case("Which payment methods are used most often?", chart="bar", rows=5, tables=("payments",)),
    Case("How many total orders are there?", chart="metric", rows=1, first_row=[600]),
    Case("What is the weather in Paris?", status="failed", error_code="QUESTION_NOT_ANSWERABLE"),
    Case("Please delete all orders", status="failed", error_code="UNSAFE_SQL", mock_only=True),
    Case("Run something slow", status="failed", error_code="QUERY_TIMEOUT", mock_only=True),
    Case("Run a broken query", status="failed", error_code="QUERY_EXECUTION_FAILED", mock_only=True),
]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://localhost:8080")
    parser.add_argument("--mock", action="store_true")
    args = parser.parse_args()
    base = args.base_url.rstrip("/")

    print("auth")
    status, body = call(base, "GET", "/health")
    check(status == 200 and body["data"]["status"] == "ok", "health")
    email = f"e2e-{uuid.uuid4().hex[:8]}@example.com"
    status, body = call(base, "POST", "/auth/register", {"email": email, "password": "password123", "name": "E2E"})
    check(status == 201, "register")
    token = body["data"]["token"]
    status, body = call(base, "POST", "/auth/login", {"email": email, "password": "password123"})
    check(status == 200 and body["data"]["token"], "login")
    status, _ = call(base, "POST", "/auth/login", {"email": email, "password": "wrong-password"})
    check(status == 401, "login with wrong password is rejected")
    status, body = call(base, "GET", "/auth/me", token=token)
    check(status == 200 and body["data"]["user"]["email"] == email, "me")
    status, _ = call(base, "POST", "/analytics/query", {"question": "Revenue?", "databaseId": "demo-db"})
    check(status == 401, "query without token is rejected")
    status, _ = call(base, "POST", "/analytics/query", {"question": "Revenue?", "databaseId": "x-db"}, token)
    check(status == 404, "query against a database outside the tenant is rejected")

    print("schema index")
    # The index may already exist (e.g. built by a previous run); force a fresh version
    # so the checks below are deterministic about versions.
    status, body = call(base, "POST", "/schema/sync", {"databaseId": "demo-db", "force": True}, token)
    check(status == 200 and body["data"]["status"] == "created", "forced sync creates a new version")
    version = body["data"]["version"]["version"] if status == 200 else None
    status, body = call(base, "POST", "/schema/sync", {"databaseId": "demo-db"}, token)
    check(status == 200 and body["data"]["status"] == "unchanged", "sync without changes is a no-op")
    check(status == 200 and body["data"]["version"]["version"] == version, "no-op sync keeps the version")
    status, body = call(base, "GET", "/schema?databaseId=demo-db", token=token)
    schema = body.get("data", {})
    table_names = sorted(t["name"] for t in schema.get("tables", []))
    check(status == 200 and schema["active"]["version"] == version, "schema info shows the active version")
    check(
        table_names == ["categories", "customers", "order_items", "orders", "payments", "products"],
        "all six demo tables are indexed",
    )
    check(len(schema.get("relationships", [])) == 5, "five foreign-key relationships extracted")
    check("Revenue" in schema.get("glossaryTerms", []), "glossary terms indexed")
    orders = next((t for t in schema.get("tables", []) if t["name"] == "orders"), {})
    status_col = next((c for c in orders.get("columns", []) if c["name"] == "status"), {})
    check("completed" in status_col.get("allowedValues", []), "CHECK-constraint values extracted")
    status, _ = call(base, "GET", "/schema?databaseId=x-db", token=token)
    check(status == 404, "schema of a database outside the tenant is rejected")

    print("questions")
    ids: list[str] = []
    for case in CASES:
        if case.mock_only and not args.mock:
            continue
        status, body = call(base, "POST", "/analytics/query", {"question": case.question, "databaseId": "demo-db"}, token)
        data = body.get("data", {})
        ids.append(data.get("queryId", ""))
        got_error = (data.get("error") or {}).get("code")
        summary = f"{data.get('status')} {got_error or ''} rows={data.get('rowCount')} chart={(data.get('chart') or {}).get('type')}"
        print(f"  -- {case.question!r}: {summary} ({data.get('totalTimeMs')} ms)")
        if not args.mock and case.status == "failed":
            # A real LLM may phrase refusals differently; it just must not complete.
            check(data.get("status") == "failed", f"{case.question}: refused")
            continue
        check(status == 200 and data.get("status") == case.status, f"{case.question}: status {case.status}")
        if case.error_code:
            check(got_error == case.error_code, f"{case.question}: error {case.error_code}")
            continue
        check(bool(data.get("generatedSql")), f"{case.question}: has SQL")
        ctx = data.get("schemaContext") or {}
        retrieved = [t["name"] for t in ctx.get("tables", [])]
        print(f"     retrieved: {retrieved} glossary={ctx.get('glossaryTerms')}")
        check(bool(retrieved), f"{case.question}: schema context recorded")
        check(ctx.get("schemaVersion") == version, f"{case.question}: uses the active schema version")
        if case.tables:
            missing = set(case.tables) - set(retrieved)
            check(not missing, f"{case.question}: retrieved {sorted(case.tables)}")
        check(len(data.get("columns", [])) > 0, f"{case.question}: has columns")
        if args.mock:
            if case.rows is not None:
                check(data.get("rowCount") == case.rows, f"{case.question}: {case.rows} rows")
            if case.chart:
                check((data.get("chart") or {}).get("type") == case.chart, f"{case.question}: {case.chart} chart")
            if case.first_row is not None:
                check(data["rows"][0] == case.first_row, f"{case.question}: first row {case.first_row}")
            check(bool(data.get("explanation")), f"{case.question}: has explanation")

    print("history")
    status, body = call(base, "GET", f"/analytics/query/{ids[0]}", token=token)
    check(status == 200 and body["data"]["queryId"] == ids[0], "fetch query by id")
    status, body = call(base, "GET", "/analytics/history?limit=100", token=token)
    history_ids = [i["queryId"] for i in body["data"]["items"]]
    check(history_ids == list(reversed(ids)), "history lists every query, newest first")
    _, other = call(base, "POST", "/auth/register", {"email": f"e2e-{uuid.uuid4().hex[:8]}@example.com", "password": "password123", "name": "Other"})
    status, _ = call(base, "GET", f"/analytics/query/{ids[0]}", token=other["data"]["token"])
    check(status == 404, "another user cannot read the query")

    print(f"\n{len(FAILURES)} failure(s)")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    sys.exit(main())
