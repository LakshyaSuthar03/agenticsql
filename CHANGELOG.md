# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.2.2] - 2026-12-06

The schema index now updates itself when the database schema changes.

### Added
- **Postgres event triggers on the analytics database** (`ddl_command_end` and `sql_drop`, installed by provisioning). They `NOTIFY qp_schema_changed` for DDL on `public` (create, alter, rename, drop, comment) and for `GRANT`/`REVOKE`. Rolled-back DDL sends nothing.
- **Schema watcher in the AI service:**
  - `LISTEN`s per database and debounces bursts (2 s), then re-syncs every tenant with an index.
  - Reconciles on start and reconnect to catch missed notifications and glossary changes.
  - Configurable with `SCHEMA_WATCH_ENABLED` and `SCHEMA_WATCH_DEBOUNCE_MS`.
- **`sync_trigger` on every schema version** (`manual`, `lazy`, `ddl_event`, `reconcile`, `model_change`), shown in the Schema page history and the API.
- **Glossary warnings:** terms whose `Tables:` name a table that no longer exists are logged and shown on the Schema page.
- **Integration tests with real Postgres:** a multi-statement migration produces one sync and indexes the new table; `DROP` removes it; rolled-back DDL and `CREATE INDEX` create no version.

## [0.2.1] - 2026-12-06

Fixes schema retrieval for chat providers that have no embeddings API (found
running against Groq), and fixes a retrieval miss found by checking real model
output.

### Added
- **`EMBEDDING_PROVIDER=local`:**
  - Runs `BAAI/bge-small-en-v1.5` (384 dimensions) on CPU inside the AI service via fastembed.
  - Needs no key; the model is cached in a `models` volume and warmed up in the background at startup.
  - `openai` remains the default.
- **Retrieval reason `reference`:** tables referenced by strongly matching foreign-key columns are now included. "Revenue by category" now returns category names instead of `category_id`.
- **New error code `LLM_RATE_LIMITED`** (HTTP 429 from the LLM provider), with a hint in the UI.
- **Docs:** README section on using Groq.

### Fixed
- **Default prompt version:** the `PROMPT_VERSION` default in `.env.example` and Compose was still `v1`; it is now `v2`.
- **Container cache directory:** the AI container's HuggingFace cache (`HF_HOME`) now points at a writable directory. Model downloads failed with "permission denied" because the service user has no home directory.

### Changed
- **`rag.schema_documents.embedding`** is now `vector` without a fixed size (migration). Each version records its dimensions and searches are version-scoped.

## [0.2.0] - 2026-12-06

Schema-aware RAG: the SQL generator now sees only the schema relevant to each
question, retrieved from a versioned pgvector index.

### Added
- **Schema extraction** through the read-only role:
  - Tables and columns from `information_schema`.
  - Primary and foreign keys, CHECK-constraint value lists, and comments from `pg_catalog`.
  - Only objects the role can SELECT are included.
- **Curated descriptions** for every demo table and column, as a `COMMENT ON` migration.
- **Embedded documents** in `querypilot_app.rag` (pgvector, 1536 dimensions, OpenAI `text-embedding-3-small` by default): table, column and glossary documents.
- **Schema versioning:**
  - A SHA-256 fingerprint over metadata, glossary and embedding configuration.
  - Syncs publish atomically under an advisory lock.
  - Unchanged syncs are no-ops.
  - Superseded versions keep their metadata but not their vectors.
  - The index is built lazily on the first question, and rebuilt automatically if the embedding model changes.
- **Retrieval:**
  - Top tables by best table or column similarity.
  - Tables required by retrieved business definitions (new `Tables:` lines in the glossary).
  - Foreign-key shortest-path expansion with bridge tables.
  - A compact rendered context.
  - Every search is filtered by tenant, database and version.
- **Prompt `v2`** (now the default), which tells the model the schema is partial. `v1` remains available.
- **API:**
  - `GET /api/v1/schema` and `POST /api/v1/schema/sync`.
  - `schemaContext` on query results.
  - New error codes `SCHEMA_RETRIEVAL_FAILED`, `SCHEMA_NOT_INDEXED`, `SCHEMA_SYNC_FAILED` and `AI_SERVICE_UNAVAILABLE`.
- **Web:**
  - A "Schema context" panel on results showing retrieved tables with reason and score, definitions and join paths.
  - A **Schema** page showing indexed tables, keys, allowed values, relationships, glossary and version history, with Sync and Force re-index buttons.
- **Mock LLM:** `/v1/embeddings` with deterministic lexical embeddings, so retrieval runs end to end without a key.
- **Tests:** schema unit tests (parsing, documents, fingerprints, ranking, path expansion, rendering) and integration tests (extraction, versioning, concurrent syncs, tenant scoping, model-change re-index). The e2e test now checks the schema index and per-question retrieval.

### Changed
- **Database provisioning:** roles, databases, privileges and extensions are now provisioned by `db/src/provision.ts`, idempotently and as superuser, in the `migrate` job on every start. It replaces the one-shot `db/init` script.
  - Existing v0.1 volumes are upgraded in place.
  - Role passwords are re-applied from `.env`.
- **New `qp_ai` role** for the AI service's schema index. It has access to `querypilot_app.rag` only.
- **Glossary:** each term declares the tables its definition requires.
- **Removed:** the hand-written `knowledge/demo-db/schema.md`. The schema now comes from the database.

### Upgrade notes
- Add `AI_DB_PASSWORD` to `.env` (Compose refuses to start without it). `EMBEDDING_MODEL` is optional.
- Then run `docker compose up -d --build --wait`. No data is lost.

## [0.1.0] - 2026-12-06

Basic text-to-SQL: the first working end-to-end release.

### Added
- **Web app** (React 19, TypeScript, Vite, Tailwind 4, Recharts 3):
  - Sign-in and registration.
  - Chat-style analytics page with example questions.
  - Result cards showing the explanation, a chart (bar, line, multi-series line or stat tiles, switchable between bar and line), the results table, a collapsible generated-SQL viewer with copy, status and timing details.
  - Query history with pagination, and a query detail page.
- **API** (Node 22, Express 5, TypeScript):
  - `/api/v1` endpoints for auth (`register`, `login`, `me`) and analytics (`databases`, `query`, `query/:id`, `history`).
  - JWT auth, zod validation, a consistent response envelope, structured pino logs with request IDs, and Helmet.
- **AI service** (FastAPI, LangChain, OpenAI):
  - SQL generation with structured output from versioned prompt files and a fixed schema description plus business glossary.
  - A coarse SQL pre-check, then read-only execution with a timeout and row cap.
  - Deterministic chart suggestion and LLM result explanation.
  - Internal-token auth.
- **Database:**
  - PostgreSQL 17 with two databases (app and demo e-commerce).
  - Dedicated `qp_app`, `qp_demo_owner` and `qp_readonly` roles.
  - SQL migrations (node-pg-migrate) and a deterministic seed: 8 categories, 40 products, 120 customers, 600 orders and about 1,400 order items, spread over 18 months.
- **Business glossary:** authoritative definitions of revenue, completed order, AOV, total orders and unique customers.
- **Docker Compose stack:** web (nginx), api, ai-service, postgres, redis (provisioned for v0.2) and a one-off migrate job, all with health checks.
- **Mock LLM:** an OpenAI-compatible mock and a Compose overlay for keyless demos and end-to-end tests.
- **Tests:**
  - AI service: 60 pytest tests, including integration tests against the real read-only role.
  - API: 25 vitest tests, including Postgres repository integration tests.
  - Web: 5 tests.
  - End-to-end smoke script.
- **Documentation:** README, ARCHITECTURE, API, SECURITY and EVALUATION.
