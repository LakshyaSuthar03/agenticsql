# QueryPilot

**AI-powered text-to-SQL analytics agent.** Ask a question about a PostgreSQL database in plain English. QueryPilot finds the relevant part of the schema, generates SQL with an LLM, and runs it with a read-only database role. It then shows the results as a table and a chart, with a short explanation.

> Current release: **v0.2.2 — Schema-aware RAG** (local embeddings for providers such as Groq, automatic re-indexing on schema changes). See [CHANGELOG.md](CHANGELOG.md). SQLGlot validation (v0.3), LangGraph (v0.4) and human approval (v0.5) are planned. None of them is implemented yet.

```
React (Vite, Tailwind, Recharts) ──▶ Node/Express API ──▶ FastAPI AI service ──▶ OpenAI
                                       │ JWT, history          │ read-only role
                                       ▼                       ▼
                                  querypilot_app          demo_ecommerce   (one PostgreSQL 17 instance)
```

## What it does

- Register and sign in. Users get a JWT; tenant and user identity come from the token, never from the browser.
- **Schema-aware retrieval (v0.2):**
  - Schema metadata (tables, columns, types, keys, CHECK values, comments) and the approved business glossary are extracted and embedded into **pgvector**.
  - Each question retrieves only the relevant tables. It also gets the tables its business definitions require and the foreign-key bridge tables needed to join them.
  - The retrieved context is shown on every result and stored with the query.
- **Versioned schema index that stays up to date by itself:**
  - Postgres event triggers notify the AI service when the analytics schema changes (`CREATE`, `ALTER`, `RENAME`, `DROP`, `COMMENT`, `GRANT`). It then re-syncs, about 2 s after the migration commits.
  - A sync only re-embeds when the metadata fingerprint actually changed.
  - The first question builds the index. The **Schema** page shows each version and what triggered it, and has a manual Sync button.
- Ask a question in a chat-style dashboard and get back:
  - the generated SQL
  - a results table
  - a chart chosen automatically from the result's shape (bar, line, multi-series line or stat tiles)
  - a natural-language explanation
- Queries run as `qp_readonly`, a role that can only `SELECT` from the demo schema. Each query runs inside a `READ ONLY` transaction with a 5 s timeout and a 500-row cap.
- Every question is saved to your query history, together with:
  - the SQL
  - the results
  - timings
  - token usage
  - the prompt version used
- The database is a realistic e-commerce dataset (8 categories, 40 products, 120 customers, 600 orders, 18 months). It is deterministic: re-seeding always produces identical rows.

## Quick start (Docker)

Requirements: Docker with Compose v2. The commands below generate local secrets.

```bash
cp .env.example .env
# Replace each change-me value; for example:
for k in POSTGRES_PASSWORD APP_DB_PASSWORD AI_DB_PASSWORD DEMO_OWNER_PASSWORD READONLY_DB_PASSWORD; do
  sed -i "s/^$k=.*/$k=$(openssl rand -hex 16)/" .env
done
sed -i "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/; s/^AI_SERVICE_TOKEN=.*/AI_SERVICE_TOKEN=$(openssl rand -hex 32)/" .env
# Add your key:
#   OPENAI_API_KEY=sk-...

docker compose up -d --build --wait
```

Open **http://localhost:8080**, create an account and ask a question.

On every start, the one-off `migrate` service runs three steps:
1. **Provisions** roles, databases, privileges and the pgvector extension as superuser. This is idempotent; see `db/src/provision.ts`.
2. **Applies** migrations.
3. **Seeds** the demo data if the database is empty.

The API and AI service start once that job succeeds.

### Upgrading from v0.1.0

1. Add `AI_DB_PASSWORD` (new) and optionally `EMBEDDING_MODEL` to `.env`.
2. Run `docker compose up -d --build --wait`.

Provisioning creates the new `qp_ai` role and the extension on your existing volume, and the migrations add the `rag` schema. No data is lost. The schema index is built on the first question or the first sync.

### Using Groq (or another OpenAI-compatible chat provider)

Groq serves chat models but **no embeddings**. Use it for SQL generation and let QueryPilot embed the schema locally. Set these in `.env`:

```
OPENAI_API_KEY=gsk_...                        # your Groq key
OPENAI_BASE_URL=https://api.groq.com/openai/v1
OPENAI_MODEL=openai/gpt-oss-120b              # any Groq chat model with JSON-schema output
EMBEDDING_PROVIDER=local                      # BAAI/bge-small-en-v1.5 on CPU, in the AI container
```

On first start the AI service downloads the embedding model, about 67 MB, into the `models` volume. The schema then re-indexes automatically on the first question.

Free-tier plans allow only a few requests per minute, and every question makes two LLM calls. When the limit is hit, questions fail with `LLM_RATE_LIMITED`; wait a minute and retry.

### No OpenAI key? Use the mock LLM

`docker-compose.mock-llm.yml` points the AI service at a small OpenAI-compatible mock (`scripts/mock-llm/server.py`). The mock answers a fixed set of questions with canned SQL and returns deterministic **lexical** embeddings (hashed word stems). Retrieval therefore works when a question shares words with the schema descriptions, but has none of the semantic quality of a real model. Everything else (LangChain client, pgvector index, execution, charts, history) is real. Use it for demos without a key and for end-to-end tests:

```bash
docker compose -f docker-compose.yml -f docker-compose.mock-llm.yml up -d --build --wait
npm run e2e:mock      # ~95 end-to-end checks against the running stack
```

The questions the mock knows are listed in `CANNED` in `scripts/mock-llm/server.py`. They include three deliberately bad outputs, to demonstrate the safety layers: `delete`, `slow` and `broken`.

## Local development

Run Postgres in Docker and the three apps on the host.

| Tool | Version |
|---|---|
| Node | 22+ |
| uv | 0.13+ (installs Python 3.12 for the AI service) |

```bash
npm install
(cd apps/ai-service && uv sync)
docker compose up -d postgres

# Connection URLs for host processes (127.0.0.1:5432):
set -a; . ./.env; set +a
export ADMIN_DATABASE_URL="postgres://postgres:$POSTGRES_PASSWORD@127.0.0.1:5432/postgres"
export APP_DATABASE_URL="postgres://qp_app:$APP_DB_PASSWORD@127.0.0.1:5432/querypilot_app"
export DEMO_OWNER_DATABASE_URL="postgres://qp_demo_owner:$DEMO_OWNER_PASSWORD@127.0.0.1:5432/demo_ecommerce"
npm run db:provision && npm run db:migrate && npm run db:seed

# AI service (port 8000)
(cd apps/ai-service && \
  DATABASE_URLS="{\"demo-db\": \"postgresql://qp_readonly:$READONLY_DB_PASSWORD@127.0.0.1:5432/demo_ecommerce\"}" \
  RAG_DATABASE_URL="postgresql://qp_ai:$AI_DB_PASSWORD@127.0.0.1:5432/querypilot_app" \
  uv run uvicorn app.server:app --reload --port 8000)

# API (port 4000), in another shell with the same exports
DATABASE_URL=$APP_DATABASE_URL AI_SERVICE_URL=http://127.0.0.1:8000 npm run dev -w apps/api

# Web (port 5173; proxies /api to :4000)
npm run dev -w apps/web
```

Re-seed the demo data from scratch with `npm run seed -w db -- --reset`.

## Tests

| Command | What it covers |
|---|---|
| `npm run test:ai` | AI service unit tests: SQL pre-check, chart heuristic, prompts, glossary parsing, documents, fingerprints, table ranking and FK path expansion, API contract (fake LLM and retriever). **Integration tests** run against real Postgres when the `TEST_*` variables are set: the read-only role (writes, DDL, data-modifying CTEs, hidden schemas, timeout, row cap), and schema extraction, sync versioning, concurrent syncs, tenant-scoped vector search and retrieval |
| `npm test -w apps/api` | API: auth, validation, tenant/user scoping, schema routes, AI-failure handling, error envelopes, AI client; **Postgres repository tests** when `TEST_APP_DATABASE_URL` is set |
| `npm test -w apps/web` | Chart data pivoting and formatting |
| `npm run lint:ai`, `npm run typecheck` | ruff + mypy `--strict`; `tsc` strict across all TS workspaces |
| `npm run e2e:mock` / `npm run e2e` | Full-stack smoke test through the web proxy, with the mock LLM or a real one |

The integration tests need these variables:

```bash
export TEST_READONLY_DATABASE_URL="postgresql://qp_readonly:$READONLY_DB_PASSWORD@127.0.0.1:5432/demo_ecommerce"
export TEST_APP_DATABASE_URL="postgres://qp_app:$APP_DB_PASSWORD@127.0.0.1:5432/querypilot_app"
export TEST_RAG_DATABASE_URL="postgresql://qp_ai:$AI_DB_PASSWORD@127.0.0.1:5432/querypilot_app"
```

## Repository layout

```
apps/web/          React + TypeScript + Vite + Tailwind + Recharts
apps/api/          Express 5 + TypeScript: auth, validation, history, AI-service client
apps/ai-service/   FastAPI + LangChain: schema RAG (app/schema), SQL generation, read-only execution, charts
db/                Provisioning, SQL migrations (node-pg-migrate), deterministic seed
prompts/v1, v2/    Version-controlled prompt templates (version is stored on every query)
knowledge/demo-db/ Approved business glossary (indexed for retrieval)
scripts/           End-to-end smoke test and the OpenAI-compatible mock
```

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md): components, request flow, data model, design decisions
- [API.md](API.md): public and internal API contracts
- [SECURITY.md](SECURITY.md): security controls in v0.1.0 and known gaps
- [EVALUATION.md](EVALUATION.md): how quality is measured now and the v1.0 plan
- [knowledge/demo-db/business_glossary.md](knowledge/demo-db/business_glossary.md): metric definitions

## Troubleshooting

- **Every query fails with `LLM_NOT_CONFIGURED`.** Set `OPENAI_API_KEY` in `.env`, then run `docker compose up -d ai-service`.
- **The model rejects `temperature`.** Some reasoning models only accept the default; set `OPENAI_TEMPERATURE=1`.
- **You changed a DB password in `.env`.** Run `docker compose up -d --build --wait`. Provisioning re-applies role passwords on every start.
- **Queries fail with `SCHEMA_RETRIEVAL_FAILED`.** The embedding call or the index store failed; check the `ai-service` logs. If your chat provider has no embeddings API (Groq, for example), set `EMBEDDING_PROVIDER=local`.
- **Queries fail with `LLM_RATE_LIMITED`.** Your LLM plan's per-minute limit was reached. Wait a minute and retry.
- **Retrieval missed a table after a schema change.** Schema changes are picked up automatically about 2 s after they commit. Check the `ai-service` logs for `schema_watch.change_detected`. If the watcher is disabled (`SCHEMA_WATCH_ENABLED=false`), or you changed only the glossary file, open **Schema** and click **Sync**. The AI service also runs this check on every restart.
- **Schema page warns that the glossary refers to unknown tables.** A table was renamed or dropped. Update `Tables:` and the definition text in `knowledge/<db>/business_glossary.md`, then restart the AI service or click **Sync**.
- **Port already in use.** Change `WEB_HOST_PORT`, `API_HOST_PORT` or `POSTGRES_HOST_PORT` in `.env`.
# agenticsql
# agenticsql
# agenticsql
