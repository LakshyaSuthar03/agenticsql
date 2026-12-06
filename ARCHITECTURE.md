# Architecture (v0.2.2)

## Components

```
                 ┌──────────────────────────────── docker network ────────────────────────────────┐
 Browser ──HTTP──▶ web (nginx)                                                                      │
                 │  static SPA + /api/* reverse proxy                                              │
                 │        │                                                                        │
                 │        ▼                                                                        │
                 │  api (Node 22, Express 5)        x-internal-token     ai-service (FastAPI)      │
                 │  • JWT auth, zod validation  ───────────────────────▶ • schema RAG (app/schema) │
                 │  • tenant/user from token       /internal/v1/...     • prompt registry         │
                 │  • query history                                      • LangChain ChatOpenAI ───┼──▶ OpenAI API
                 │  • schema endpoints (proxy)                           • OpenAI embeddings ──────┼──▶ (chat + embeddings)
                 │        │ qp_app                                       • read-only executor      │
                 │        ▼                                     qp_ai │      │ qp_readonly        │
                 │  ┌──────────────── PostgreSQL 17 + pgvector ───────┼──────┼──────────────┐     │
                 │  │ querypilot_app                                  ▼      │              │     │
                 │  │   public: tenants, users, databases, queries           │              │     │
                 │  │   rag:    schema_versions, schema_documents (vector)   ▼              │     │
                 │  │ demo_ecommerce: categories, products, customers, orders,             │     │
                 │  │                 order_items, payments                                │     │
                 │  └──────────────────────────────────────────────────────────────────────┘     │
                 │  redis (provisioned, unused until v1.0)                                         │
                 └─────────────────────────────────────────────────────────────────────────────────┘
```

Published ports:
- `web` on 8080 and `api` on 4000, both bound to 127.0.0.1.
- `postgres` on 5432, localhost only, for development.

`ai-service` has no published port, so only containers on the network can reach it.

## Request flow: `POST /api/v1/analytics/query`

1. **web:** sends `{question, databaseId}` with `Authorization: Bearer <jwt>`.
2. **api:** handles the request in these steps:
   1. Verifies the JWT. The tenant and user come from its claims.
   2. Validates the body with zod.
   3. Checks that `databaseId` belongs to the tenant.
   4. Inserts a `queries` row with `status = running`.
   5. Calls the AI service with `x-internal-token` and `x-request-id`.
3. **ai-service:** runs the pipeline in `app/pipeline.py`:
   1. **Retrieves schema** (`app/schema/retriever.py`):
      1. Gets the active schema version for `(tenant, database)`. If none exists, or it was embedded with a different model, it is built first (a lazy sync).
      2. Embeds the question.
      3. Runs a cosine search over the table and column documents of that version, filtered by `tenant_id`, `database_id` and `schema_version_id`. Each table gets the score of its best-matching table or column document, and the top N (`RETRIEVAL_TOP_TABLES`, default 3) are kept, reason `semantic`.
      4. Runs a cosine search over glossary documents and keeps the top K (`RETRIEVAL_GLOSSARY_TERMS`, default 3).
      5. Adds the tables each retrieved definition declares (`Tables:` line), reason `definition`. A definition is useless to the model without its tables.
      6. Adds the tables referenced by foreign-key columns among the strongest hits (the top 2N), reason `reference`. "Revenue by category" matches `products.category_id`, and the readable names live in `categories`, which can rank just below the cut-off on its own.
      7. Expands along foreign keys. For each table, a breadth-first search finds the shortest path from the tables already chosen, and intermediate tables are added, reason `relationship`. For example, `{categories, orders}` gains `products` and `order_items`. The total is capped at `RETRIEVAL_MAX_TABLES` (default 8).
      8. Renders a compact context: the chosen tables with columns, types, keys, allowed values and descriptions; the relationships among them; and the chosen definitions.
   2. Generates SQL with `prompts/<version>/sql_generation.txt` using structured output `{answerable, sql, reason}`. The v2 prompt tells the model the schema is partial and to refuse if needed tables are missing.
   3. Runs the coarse pre-check, then **read-only execution** as `qp_readonly`:
      - `BEGIN READ ONLY`
      - a statement timeout
      - a server-side cursor
      - a row cap
   4. Picks a chart type deterministically and generates the explanation (non-fatal if it fails).
   5. Returns the result plus `schema_context`: the version, each table with its reason and score, the glossary terms and the join paths.
4. **api:** validates the AI service's response, stores it on the query (including `schema_version_id` and `schema_context`) and returns it.

### Failure handling

Failures after the query row exists are recorded on the query and returned as `200` with `status: "failed"` and `error {code, message}`. This includes `SCHEMA_RETRIEVAL_FAILED` and the LLM and SQL errors.

Transport-level problems use the error envelope with a proper HTTP status.

## When the index is re-synced

| Trigger (`sync_trigger`) | How |
|---|---|
| `ddl_event` | **Automatic.** Event triggers in the analytics database (`qp_internal.notify_ddl` on `ddl_command_end`, `qp_internal.notify_drop` on `sql_drop`, installed by provisioning) send `NOTIFY qp_schema_changed` for DDL on `public` and for `GRANT`/`REVOKE`. NOTIFY is transactional, so a rolled-back migration sends nothing. `app/schema/watcher.py` holds a `LISTEN` connection per database, as the read-only role. After a 2 s quiet period (`SCHEMA_WATCH_DEBOUNCE_MS`) it syncs every tenant with an index for that database. |
| `reconcile` | **Automatic.** Whenever the watcher (re)connects (service start, database restart), because notifications sent while nobody listened are lost. This also picks up glossary-file changes shipped with a deployment. |
| `lazy` | The first question for a database with no index |
| `model_change` | A question arrives while the active index was built with a different embedding model |
| `manual` | **Schema → Sync**, or `POST /api/v1/schema/sync` |

Every path runs the same fingerprinted sync below. Harmless DDL such as `CREATE INDEX` costs only a catalog read and creates no version. The event-trigger functions catch their own errors (`RAISE WARNING`), so a notification problem can never block a migration.

## Schema sync

`app/schema/sync.py`:

1. **Extract** through the read-only connection (`app/schema/extractor.py`):
   - Tables and columns from `information_schema`.
   - Primary keys, foreign keys, single-column `CHECK (col IN (...))` value lists, and table and column comments from `pg_catalog`.

   `information_schema.table_constraints` and `referential_constraints` only show constraints on tables the role can *write*, so they are empty for a SELECT-only role. Only objects the role can SELECT are indexed. **No data rows are read.**
2. **Load the approved glossary** from `knowledge/<database_id>/business_glossary.md`, one term per `## Heading`, with an optional `Tables:` line. Declared tables that no longer exist (renamed or dropped) are recorded as `missing_tables`, logged, and shown as a warning on the Schema page.
3. **Fingerprint** a SHA-256 over the metadata, the glossary, the embedding model, the dimensions and the document template version.
4. In one transaction, holding `pg_advisory_xact_lock(tenant:database)` so concurrent syncs serialize:
   - If the active version has the same fingerprint (and `force` is false), return `unchanged`. There is no embedding call.
   - Otherwise:
     1. Build documents: one per table, one per non-surrogate-key column and one per glossary term.
     2. Embed them in a batch.
     3. Insert a new `schema_versions` row (`version = max + 1`) and its documents.
     4. Mark the previous version `superseded` and delete its vectors, keeping its metadata for history.
     5. Commit.

     Readers see either the old index or the complete new one, never a partial one.

Curated descriptions live in the database as `COMMENT ON` statements, added by a migration. The index therefore reflects whatever the database says, and changes to them flow through sync.

## Data model

**`querypilot_app`**

| table | purpose |
|---|---|
| `public.tenants`, `public.users` | Tenancy and accounts (bcrypt hashes) |
| `public.databases` | Analytics databases a tenant may query. No credentials. |
| `public.queries` | One row per question: SQL, results (≤ 500 rows), chart, timings, tokens, prompt version, **`schema_version_id`** and **`schema_context`** (v0.2) |
| `rag.schema_versions` | One per indexed snapshot of `(tenant, database)`: version number, fingerprint, status (`active`, `superseded`), embedding model, metadata snapshot (JSON), document count. A partial unique index allows only one active version. |
| `rag.schema_documents` | Embedded documents: kind (`table`, `column`, `glossary`), names, text, and `embedding vector`. The column has no fixed size, so models of any dimension work; each version records its `embedding_dimensions`, and searches are scoped to one version, so sizes never mix. `tenant_id` and `database_id` are denormalized so every search filters on them explicitly. |

Per-database document sets are tens of rows, so search is an exact scan over a btree-filtered set. An HNSW index would only pay off at a much larger scale.

**`demo_ecommerce`**: six tables with foreign keys, CHECK constraints, indexes, and descriptive comments on every table and column.

## Roles

| role | can | used by |
|---|---|---|
| `qp_app` | owns `querypilot_app` (including the `rag` schema) | api, migrations |
| `qp_ai` | `CONNECT` to `querypilot_app`; `USAGE` on `public` (to resolve the `vector` type); `SELECT, INSERT, UPDATE, DELETE` on `rag.*` only | ai-service schema index |
| `qp_demo_owner` | owns `demo_ecommerce` | migrations, seed |
| `qp_readonly` | `CONNECT` to `demo_ecommerce`; `SELECT` on `public` tables | ai-service executor and metadata extraction |

`db/src/provision.ts` creates them idempotently as superuser on every start, together with the databases, privileges and the pgvector extension. pgvector is not a trusted extension, so a superuser must install it. The script also re-applies passwords from the environment.

## Key decisions

| Decision | Why |
|---|---|
| Python service executes generated SQL, Node never does | Keeps the dangerous capability in one place with one restricted role |
| Two databases in one Postgres instance | Hard isolation between app data and analytics data without two servers |
| Vectors in Postgres (pgvector) rather than a separate vector DB | One datastore, transactional publishes, and the same tenant filters as the rest of the data |
| Table, column **and** glossary documents | Column-level matches ("payment method", "order date") find tables whose table-level description doesn't mention the term |
| Definitions declare required tables | The glossary mentions tables in order to exclude them ("never use `payments.amount`"), so inferring tables from the prose would be wrong. An explicit list is curated with the definition. |
| Foreign-key path expansion | Retrieval finds what the question is *about*; joins need the tables *in between*. Bridge tables are marked so users can tell them apart. |
| Fingerprinted, versioned index with atomic publish | Sync is cheap when nothing changed, history is kept, and queries record the version they used, which is needed for evaluation and debugging |
| Lazy build on first query; DDL event triggers plus LISTEN/NOTIFY for changes | Push-based and immediate, with no polling. It's native Postgres, with no extra infrastructure, and transactional, so only committed changes count. Reconciliation on (re)connect covers missed notifications. |
| Pluggable embedding provider: `openai` or `local` (fastembed, `BAAI/bge-small-en-v1.5`, 384 dimensions, CPU) | Some chat providers (e.g. Groq) have no embeddings API. A small local model needs no key, keeps schema text and questions inside the container for embedding, and is semantically much better than lexical matching. It is warmed up in a background thread at startup. |
| Foreign-key reference expansion | Embedding scores for a small schema sit close together, so a fixed top-N can cut off the table that holds the labels. Following a strongly matched FK column to its target doesn't depend on the model and is easy to explain. |
| Re-index when the embedding model changes | Vectors from different models are not comparable; this also makes switching from the mock to OpenAI safe |
| Curated descriptions as `COMMENT ON` in a migration | Descriptions are version-controlled, reviewable and live next to the schema they describe. Not LLM-generated, so the model never invents meaning. |
| Prompt v2 alongside v1 | v2 tells the model the schema is partial. Both versions stay in the repository, and each query records the one it used. |
| Deterministic lexical embeddings in the mock | Exercises the real embedding client, pgvector and retrieval code in CI without a key. The limits are documented. |

## What changes next

| Version | Change |
|---|---|
| v0.3 | SQLGlot AST validation replaces `app/sql_guard.py`: table and column allowlists (the retrieved context is a natural input), required `LIMIT`, construct blocklist |
| v0.4 | The pipeline becomes a LangGraph graph. Retrieval becomes a node, and correction loops can re-retrieve. |
| v0.5 | Approval interrupt before execution |
| v1.0 | Redis caching of schema metadata, a retrieval-accuracy benchmark, and admin-only sync |
