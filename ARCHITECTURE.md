# Architecture (v0.1.0)

## Components

```
                 ┌─────────────────────────────── docker network ───────────────────────────────┐
 Browser ──HTTP──▶ web (nginx)                                                                    │
                 │  static SPA + /api/* reverse proxy                                            │
                 │        │                                                                      │
                 │        ▼                                                                      │
                 │  api (Node 22, Express 5)        x-internal-token     ai-service (FastAPI)    │
                 │  • JWT auth, zod validation  ───────────────────────▶ • prompt registry       │
                 │  • tenant/user from token       POST /internal/v1/   • LangChain ChatOpenAI ─┼──▶ OpenAI API
                 │  • query history                     query           • SQL pre-check         │
                 │        │ qp_app                                       • read-only executor    │
                 │        ▼                                              • chart heuristic       │
                 │  ┌───────────── PostgreSQL 17 (pgvector image) ──────────────┐ │ qp_readonly  │
                 │  │ querypilot_app: tenants, users, databases, queries        │◀┘              │
                 │  │ demo_ecommerce: categories, products, customers, orders,  │                │
                 │  │                 order_items, payments                     │                │
                 │  └───────────────────────────────────────────────────────────┘                │
                 │  redis (provisioned, unused until v0.2)                                       │
                 └───────────────────────────────────────────────────────────────────────────────┘
```

Published ports:
- `web` on 8080 and `api` on 4000, both bound to 127.0.0.1.
- `postgres` on 5432, localhost only, for development.

`ai-service` has no published port, so only containers on the network can reach it.

## Request flow: `POST /api/v1/analytics/query`

1. **web:** sends `{question, databaseId}` with `Authorization: Bearer <jwt>`.
2. **api:** handles the request in these steps:
   1. Verifies the JWT (HS256, issuer/audience, expiry). The tenant and user come from the token's claims.
   2. Validates the body with zod.
   3. Checks that `databaseId` belongs to the tenant in the `databases` table. If not, it returns 404 `DATABASE_NOT_FOUND`.
   4. Inserts a `queries` row with `status = running`.
   5. Calls the AI service with `x-internal-token` and `x-request-id`. The request ID ties log lines from both services together.
3. **ai-service:** runs the pipeline in `app/pipeline.py`:
   1. Loads `knowledge/<databaseId>/schema.md` and `business_glossary.md`, a fixed schema description (v0.1).
   2. Renders `prompts/<version>/sql_generation.txt` and calls the LLM with **structured output** `{answerable, sql, reason}` (strict JSON schema).
   3. If the model returns `answerable = false`, the pipeline stops with `QUESTION_NOT_ANSWERABLE`. Nothing is executed.
   4. Runs a coarse pre-check: one statement that starts with `SELECT` or `WITH`. It fails with `UNSAFE_SQL`. This is not the security boundary (see SECURITY.md).
   5. Executes the SQL as `qp_readonly`:
      - `BEGIN READ ONLY`
      - `SET LOCAL statement_timeout`
      - a server-side cursor (`DECLARE … CURSOR` only accepts a query)
      - `fetchmany(max_rows + 1)` to detect truncation
   6. Converts values to JSON (Decimal to float, timestamps to ISO strings) and picks a chart type deterministically from the result shape.
   7. Calls the LLM with `result_explanation.txt` and the first 20 rows. If this call fails, the data is still returned without an explanation.
4. **api:** validates the AI service's response with zod, stores the outcome on the `queries` row, and returns it.

### Failure handling

Failures that happen after the query row exists are recorded on the query and returned as `200` with `status: "failed"` and an `error {code, message}`. This covers the LLM, the SQL, a timeout, or the AI service being down. The client always gets a `queryId`, and history shows failed attempts.

Transport-level problems use the error envelope with a proper HTTP status: authentication, validation, unknown database and unexpected bugs.

## Data model

**`querypilot_app`** (owner `qp_app`)

| table | purpose |
|---|---|
| `tenants` | `slug` unique. The migration seeds the `demo` tenant. |
| `users` | belongs to a tenant. Email stored lowercased and unique; bcrypt hash. |
| `databases` | analytics databases a tenant may query (id, display name). **No credentials:** the AI service maps the id to a connection URL from its own environment. |
| `queries` | one row per question. Holds the question, status, SQL, columns, rows (≤ 500), row count, explanation, chart spec, error code and message, DB time, end-to-end time, prompt version, model and token usage. Index `(tenant_id, user_id, created_at DESC, id DESC)` serves history keyset pagination. |

**`demo_ecommerce`** (owner `qp_demo_owner`): `categories`, `products`, `customers`, `orders`, `order_items`, `payments`, with foreign keys, check constraints on enum-like text columns, and indexes on every FK plus `orders(order_date)` and `orders(status)`. Migration bookkeeping lives in a separate `migrations` schema so the read-only role cannot see it.

## Roles

| role | can | used by |
|---|---|---|
| `qp_app` | owns `querypilot_app` | api, migrations |
| `qp_demo_owner` | owns `demo_ecommerce` | migrations, seed only |
| `qp_readonly` | `CONNECT` to `demo_ecommerce`; `USAGE` on `public`; `SELECT` on its tables | ai-service executor |

## Key decisions

| Decision | Why |
|---|---|
| Python service executes the SQL, Node never does | Keeps the dangerous capability (running model output) in one place with one restricted role. The API's pool cannot reach the analytics DB at all. |
| Two databases in one Postgres instance | Hard isolation between app data and analytics data (separate `CONNECT` grants) without running two servers. |
| Structured output for SQL generation | No regex-scraping SQL out of prose. The model must also say when a question is unanswerable instead of guessing. |
| Glossary injected verbatim | Metric definitions such as revenue (completed orders only) are fixed by the business and not left to the model. |
| Deterministic chart heuristic, not LLM | Cheaper, faster, testable, and it never picks a chart that doesn't fit the columns. |
| Prompts as files with `[system]` / `[user]` sections and `$placeholders` | Version-controlled, diffable, and they avoid brace-escaping problems with SQL. The version is stored on every query. |
| Sync FastAPI handler | The LLM SDK and psycopg calls are blocking; FastAPI runs sync handlers in a worker thread pool. Async would add complexity with no benefit at this scale. |
| `node-pg-migrate` with plain SQL files | Real, reversible migrations that are readable as SQL; one tool for both databases. |
| Deterministic seed (fixed PRNG seed, fixed date window) | Benchmark questions need stable expected answers (v1.0 evaluation). |
| Mock OpenAI-compatible server for e2e | Exercises the real LangChain client and the whole stack in CI without a key or flaky LLM output. |

## What changes next

| Version | Change |
|---|---|
| v0.2 | `knowledge/…/schema.md` is replaced by schema extracted from `information_schema`, embedded into pgvector, retrieved per question and expanded along foreign keys. Redis caches schema metadata. |
| v0.3 | `app/sql_guard.py` is replaced by SQLGlot AST validation: table and column allowlists, required `LIMIT`, construct blocklist. |
| v0.4 | `app/pipeline.py` becomes a LangGraph graph with correction loops and checkpointing. |
| v0.5 | An approval interrupt is added before execution. |

The API contract and the `queries` table are designed to absorb these changes. New columns will be added by new migrations.
