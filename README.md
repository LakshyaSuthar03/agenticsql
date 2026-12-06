# QueryPilot

**AI-powered text-to-SQL analytics agent.** Ask a question about a PostgreSQL database in plain English. QueryPilot generates SQL with an LLM and runs it with a read-only database role. It then shows the results as a table and a chart, with a short explanation.

> Current release: **v0.1.0 — Basic text-to-SQL.** See [CHANGELOG.md](CHANGELOG.md). Schema RAG (v0.2), SQLGlot validation (v0.3), LangGraph (v0.4) and human approval (v0.5) are planned. None of them is implemented yet.

```
React (Vite, Tailwind, Recharts) ──▶ Node/Express API ──▶ FastAPI AI service ──▶ OpenAI
                                       │ JWT, history          │ read-only role
                                       ▼                       ▼
                                  querypilot_app          demo_ecommerce   (one PostgreSQL 17 instance)
```

## What v0.1.0 does

- Register and sign in. Users get a JWT; tenant and user identity come from the token, never from the browser.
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
for k in POSTGRES_PASSWORD APP_DB_PASSWORD DEMO_OWNER_PASSWORD READONLY_DB_PASSWORD; do
  sed -i "s/^$k=.*/$k=$(openssl rand -hex 16)/" .env
done
sed -i "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/; s/^AI_SERVICE_TOKEN=.*/AI_SERVICE_TOKEN=$(openssl rand -hex 32)/" .env
# Add your key:
#   OPENAI_API_KEY=sk-...

docker compose up -d --build --wait
```

Open **http://localhost:8080**, create an account and ask a question.

On first start:
- Postgres creates the roles and databases (`db/init/`).
- The one-off `migrate` service applies migrations and seeds the demo data.
- The API and AI service start once that job succeeds.

### No OpenAI key? Use the mock LLM

`docker-compose.mock-llm.yml` points the AI service at a small OpenAI-compatible mock (`scripts/mock-llm/server.py`). The mock answers a fixed set of questions with canned SQL. Everything else (LangChain client, execution, charts, history) is real. Use it for demos without a key and for end-to-end tests:

```bash
docker compose -f docker-compose.yml -f docker-compose.mock-llm.yml up -d --build --wait
npm run e2e:mock      # 70+ end-to-end checks against the running stack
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
export APP_DATABASE_URL="postgres://qp_app:$APP_DB_PASSWORD@127.0.0.1:5432/querypilot_app"
export DEMO_OWNER_DATABASE_URL="postgres://qp_demo_owner:$DEMO_OWNER_PASSWORD@127.0.0.1:5432/demo_ecommerce"
npm run db:migrate && npm run db:seed

# AI service (port 8000)
(cd apps/ai-service && \
  DATABASE_URLS="{\"demo-db\": \"postgresql://qp_readonly:$READONLY_DB_PASSWORD@127.0.0.1:5432/demo_ecommerce\"}" \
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
| `npm run test:ai` | AI service: SQL pre-check, chart heuristic, prompt rendering, API contract (fake LLM), plus **integration tests against the real read-only role** (writes, DDL, data-modifying CTEs, hidden schemas, timeout, row cap) when `TEST_READONLY_DATABASE_URL` is set |
| `npm test -w apps/api` | API: auth, validation, tenant/user scoping, AI-failure handling, error envelopes, AI client; **Postgres repository tests** when `TEST_APP_DATABASE_URL` is set |
| `npm test -w apps/web` | Chart data pivoting and formatting |
| `npm run lint:ai`, `npm run typecheck` | ruff + mypy `--strict`; `tsc` strict across all TS workspaces |
| `npm run e2e:mock` / `npm run e2e` | Full-stack smoke test through the web proxy, with the mock LLM or a real one |

The integration tests need these variables:

```bash
export TEST_READONLY_DATABASE_URL="postgresql://qp_readonly:$READONLY_DB_PASSWORD@127.0.0.1:5432/demo_ecommerce"
export TEST_APP_DATABASE_URL="postgres://qp_app:$APP_DB_PASSWORD@127.0.0.1:5432/querypilot_app"
```

## Repository layout

```
apps/web/          React + TypeScript + Vite + Tailwind + Recharts
apps/api/          Express 5 + TypeScript: auth, validation, history, AI-service client
apps/ai-service/   FastAPI + LangChain: SQL generation, read-only execution, charts, explanations
db/                SQL migrations (node-pg-migrate), role/database init, deterministic seed
prompts/v1/        Version-controlled prompt templates (version is stored on every query)
knowledge/demo-db/ Schema description and authoritative business glossary used in prompts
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
- **You changed a DB password in `.env` after the first start.** Roles are created only when the volume is empty. Run `docker compose down -v` to recreate them; this deletes all data.
- **Port already in use.** Change `WEB_HOST_PORT`, `API_HOST_PORT` or `POSTGRES_HOST_PORT` in `.env`.
