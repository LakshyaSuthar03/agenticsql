# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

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
