# Evaluation

## Status in v0.2.0

There is **no LLM quality benchmark yet**; that is a v1.0 deliverable. What is in
place:

- **End-to-end smoke test** (`scripts/e2e_smoke.py`). It checks that the system works, not that the model is right:
  - With `--mock`, it asserts exact row counts, chart types, a known value (600 orders) and every failure path (unanswerable, unsafe SQL, timeout, execution error).
  - Against a real LLM, it checks that eight core questions complete with SQL and columns, and that an off-topic question is refused.
- **Deterministic seed data.** Fixed PRNG seed and fixed date window (2025-06-01 to 2026-11-30), so expected answers are stable. Verified by hashing the `orders` table across two `--reset` runs.
- **Retrieval checks.** The e2e script asserts that the schema context includes the tables each core question needs. For example, "Revenue by category" needs categories, products, order_items and orders. Integration tests check foreign-key bridging and that definition-required tables are included. In mock mode, retrieval uses lexical embeddings, so these checks prove the mechanism works, not that real embeddings are well tuned.
- **Retrieval is recorded.** Every query stores `schema_version_id` and `schema_context` (tables with reason and score, glossary terms). Retrieval accuracy can therefore be computed from history.
- **Recorded metadata.** Every query stores its SQL, prompt version, model, token usage, DB time and end-to-end time. A benchmark can be computed from history later.

## Execution success is not semantic correctness

A query that runs and returns rows can still be wrong:
- It can count cancelled orders as revenue.
- It can use `products.price` instead of the price actually charged.
- It can drop customers with an inner join where an outer join was needed.

"Executed without error" is therefore never reported as "correct". The v1.0 benchmark compares **result sets** against reference SQL, not SQL text and not mere success.

## Plan for v1.0

- **Dataset:** 30–50 questions, each with reference SQL written against the glossary, at three difficulty levels: single-table, joins, and time/ratio.
- **Metrics:**

| Metric | Definition |
|---|---|
| SQL validity rate | Share of generated SQL that passes validation (v0.3) and executes |
| Execution accuracy | Share where the result set matches the reference result set: same rows, order-insensitive unless the question asks for ordering, numeric tolerance 0.01 |
| Schema retrieval accuracy | Recall of the tables the reference SQL uses within the retrieved schema context, plus precision (context size). Used to tune `RETRIEVAL_TOP_TABLES` and `RETRIEVAL_GLOSSARY_TERMS`, whose current defaults (3 and 3) are untuned. |
| Self-correction success rate (v0.4+) | Share of initially failing queries that succeed after correction |
| Latency | p50 and p95 end-to-end time |
| Token usage | Average tokens per question |

- **Reporting:** the results are tagged with the prompt version and model, so prompt changes can be compared.
- **Relative dates:** questions with relative dates ("last 6 months") depend on `CURRENT_DATE`. The benchmark either uses absolute dates or pins a reference date.
