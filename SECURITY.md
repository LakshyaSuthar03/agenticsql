# Security (v0.2.2)

QueryPilot runs SQL written by an LLM, so it treats that SQL as untrusted input. This document lists the controls in place in v0.2.0 and the gaps that later releases will close.

## Running generated SQL

The database is the security boundary. A string check is not.

| Layer | Control | Verified by |
|---|---|---|
| Role | `qp_readonly`: no superuser, no CREATEDB, no CREATEROLE. It has `CONNECT` on `demo_ecommerce` only, `USAGE` on `public`, and `SELECT` on its tables. It cannot connect to `querypilot_app` or `postgres`, and cannot create temporary tables. | `tests/test_executor_integration.py` and manual `psql` checks |
| Role defaults | `default_transaction_read_only = on`, `statement_timeout = 5s`, `idle_in_transaction_session_timeout = 10s` | `db/init/01-roles-and-databases.sh` |
| Transaction | Every execution runs in `BEGIN READ ONLY` with `SET LOCAL statement_timeout` | integration tests (INSERT, UPDATE, DELETE, DDL and `WITH … DELETE` are all refused) |
| Cursor | SQL runs through `DECLARE … CURSOR`, which only accepts a query. The extended protocol refuses multiple statements. | integration tests |
| Result size | `fetchmany(QUERY_MAX_ROWS + 1)`; the result is flagged `truncated` | integration tests |
| Hidden metadata | Migration bookkeeping lives in a `migrations` schema that `qp_readonly` cannot use | integration tests |
| Pre-check | One statement starting with `SELECT` or `WITH` (`app/sql_guard.py`). This gives a clear error early but is **not relied on for safety**. | unit tests |
| Separation | Only the AI service holds the read-only URL. The API's pool (`qp_app`) never runs generated SQL and cannot reach the analytics database. | design; see ARCHITECTURE.md |

## Schema index (v0.2)

- **Metadata only.** The index holds table and column names, types, keys, CHECK-constraint value lists, comments and the approved glossary. It never reads or embeds data rows (`app/schema/extractor.py` only queries `information_schema` and `pg_catalog`).
- **The index mirrors permissions.** Extraction runs as `qp_readonly` and keeps only objects that role can `SELECT`. Tables the executor cannot query are never described to the model. Migration bookkeeping, in a separate schema, is excluded.
- **Separate role.** `qp_ai` can read and write `querypilot_app.rag` only. It has `USAGE` on `public` to resolve the `vector` type, but no privileges on `users`, `queries` or any other app table (verified: `permission denied for table users`).
- **Tenant filters everywhere.** `tenant_id` and `database_id` come from the verified JWT via the API. They are columns on every vector row, and every search and version lookup filters on them. Integration tests check that a different tenant id returns nothing.
- **Approved definitions only.** Business definitions come from a version-controlled glossary file, and descriptions come from `COMMENT ON` statements in a migration. The LLM never writes either.
- **Schema-change notifications.**
  - The event-trigger functions live in a `qp_internal` schema with no `PUBLIC` access.
  - The notification payload contains only command tags and object names (no data), and is truncated.
  - The functions trap their own errors, so they cannot block or fail a migration.
  - The watcher listens as `qp_readonly`.
- **Provisioning credentials.** Only the one-off `migrate` job receives the Postgres superuser URL, to create roles and the pgvector extension. Long-running services never get it.
- **Data sent to the embedding provider:** schema documents at sync time, and the question text at query time. With `EMBEDDING_PROVIDER=local`, embedding happens inside the AI container and nothing is sent out. Only the one-time model download goes to HuggingFace. The chat provider still receives the question and the retrieved schema context.

Even if the pre-check is bypassed, a write fails twice: once on privileges (`permission denied`) and once on the read-only transaction.

## Authentication and tenancy

- **Passwords:** hashed with bcrypt (cost 12), 8–72 characters. An unknown email still costs one bcrypt comparison, so response times don't reveal which emails exist, and it returns the same error message.
- **Tokens:** HS256 JWTs with a fixed issuer, audience and expiry. `JWT_SECRET` must be at least 32 characters; the API refuses to start otherwise.
- **Tenant and user identity come only from the verified token.** Request bodies cannot set them; registration picks the tenant from server config.
- **`databaseId`** is checked against the tenant's `databases` rows before anything runs.
- **Queries and history** are filtered by both `tenant_id` and `user_id`. Another user's query returns 404, not 403, so its existence isn't revealed.
- **API to AI service:** a shared secret in `x-internal-token`, compared in constant time. The AI service publishes no host port.

## Input validation and errors

- Every public input is validated with zod: field lengths, email format, the database id pattern, UUIDs and pagination bounds. The AI service validates its input again with Pydantic (`extra="forbid"`), and the API validates the AI service's responses before storing them.
- JSON bodies are capped at 16 KB.
- Errors from Postgres, the LLM and stack traces are **never** returned to clients. Users get a stable code and a generic message; details go to server logs only.
- Web responses carry Helmet headers on the API, plus a strict CSP, `X-Frame-Options: DENY` and `nosniff` from nginx.
- The SQL viewer builds React elements and never injects HTML.

## Secrets and logging

- All credentials come from environment variables, `.env` is git-ignored, and no secret has a default value. Compose refuses to start without the required values.
- The frontend never receives database credentials or the internal token.
- Logs are structured JSON (pino in the API, structlog in the AI service). Authorization headers, cookies, the internal token, passwords and tokens are redacted. Request bodies are not logged. **Result rows are never logged.** The AI service logs the question length, not its text, and logs generated SQL only at debug level.

## Known gaps in v0.1.0 (accepted, with the release that addresses each)

| Gap | Risk | Plan |
|---|---|---|
| No SQLGlot AST validation, table or column allowlists, or forced `LIMIT` | The model could read any table the read-only role can see, including `customers.email`, which is PII. Retrieval narrows what the model is *shown*, but it is not an access control. | v0.3 |
| Any tenant member can trigger a schema sync | Unchanged syncs make no embedding calls, but `force: true` re-embeds and costs tokens | v1.0: admin-only sync and rate limits |
| No rate limiting on login or queries | Brute-force attempts and LLM cost abuse | v1.0 (Redis) |
| Tokens are kept in `sessionStorage` | Any XSS could read them. Mitigated by the CSP and by not rendering HTML from data; httpOnly cookies plus CSRF protection are the alternative. | revisit in v1.0 |
| Self-registration into one demo tenant | Fine for a demo; there is no invitation or tenant administration | v1.0 user management |
| Query rows (up to 500) are stored in `querypilot_app` | Result data is persisted with the history | v1.0: retention policy and an option to store only metadata |
| A `running` row can be orphaned if the API crashes mid-request | Cosmetic: the history shows a query stuck as running | v0.4 (checkpointed workflow state) |
| The LLM sees the full schema description and up to 20 result rows | Data is sent to the LLM provider | Documented; v0.3 column policies will restrict sensitive columns |
| Prompt injection inside the question | Could steer SQL generation | Limited by the read-only role and, from v0.3, by allowlists. The model cannot change its own permissions. |

## Reporting

This is a portfolio project. Open an issue describing the problem; please don't include working exploit payloads against deployments you don't own.
