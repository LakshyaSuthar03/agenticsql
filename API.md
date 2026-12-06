# API (v0.2.2)

The base path is `/api/v1`. In Docker the web container proxies it, so the browser calls `http://localhost:8080/api/v1/...` on the same origin. The API is also published directly on `127.0.0.1:4000`.

## Conventions

**Success**
```json
{ "success": true, "data": { } }
```

**Error**
```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "requestId": "8b0c…",
    "details": [{ "path": "question", "message": "Question must be at least 3 characters" }]
  }
}
```

- `requestId` is also returned in the `x-request-id` response header. You may send your own `x-request-id` (8–64 characters from `[A-Za-z0-9-]`). It is passed on to the AI service and appears in both services' logs.
- Authenticated endpoints need `Authorization: Bearer <token>`. Tokens are HS256 JWTs and expire after `JWT_EXPIRES_IN` (default 8 hours).
- JSON bodies are limited to 16 KB.

| HTTP | `error.code` | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Body or query failed validation, or the JSON is malformed |
| 401 | `UNAUTHORIZED` | Token is missing, invalid or expired |
| 401 | `INVALID_CREDENTIALS` | Wrong email or password. The response is the same for unknown emails. |
| 404 | `NOT_FOUND` | Unknown route, or a query that doesn't exist or isn't yours |
| 404 | `DATABASE_NOT_FOUND` | `databaseId` is not registered for your tenant |
| 404 | `SCHEMA_NOT_INDEXED` | The database has no schema index yet (`GET /schema`) |
| 409 | `EMAIL_TAKEN` | Registration with an existing email |
| 413 | `PAYLOAD_TOO_LARGE` | Body over 16 KB |
| 500 | `INTERNAL_ERROR` | Unexpected error. Details are logged on the server, never returned. |
| 502 | `SCHEMA_SYNC_FAILED` | The sync could not complete. `details.reason` carries the AI service code, e.g. `LLM_NOT_CONFIGURED`. |
| 503 | `AI_SERVICE_UNAVAILABLE` | The AI service could not be reached (schema endpoints) |

## Endpoints

### `GET /health`
Liveness check. Returns `{ "status": "ok" }`.

### `POST /auth/register`
```json
{ "email": "ada@example.com", "password": "at-least-8-chars", "name": "Ada" }
```
Returns `201` with `{ user, token }`.

- The email is lowercased before it is stored.
- In v0.1 every new user joins the `demo` tenant, chosen by server configuration. Any tenant field in the request body is ignored.

### `POST /auth/login`
```json
{ "email": "ada@example.com", "password": "…" }
```
Returns `{ user, token }`.

### `GET /auth/me` (auth)
Returns `{ user }`, where `user` is `{ id, email, name, role, tenantId, createdAt }`.

### `GET /analytics/databases` (auth)
Returns `{ items: [{ id: "demo-db", displayName: "Demo E-commerce" }] }`. These are the databases your tenant may query.

### `POST /analytics/query` (auth)
```json
{ "question": "Show monthly revenue for 2026", "databaseId": "demo-db" }
```

| Field | Rules |
|---|---|
| `question` | 3–500 characters after trimming |
| `databaseId` | must match `^[a-z0-9][a-z0-9-]{0,62}$` and be registered for your tenant |

The call is synchronous and usually takes a few seconds, most of it in the LLM. It returns `200` with a **Query** object (below), whether the query completed or failed.

### `GET /schema?databaseId=demo-db` (auth)

Returns the active schema index for a tenant database:

```json
{
  "databaseId": "demo-db",
  "active": {
    "versionId": "…",
    "version": 2,
    "status": "active",
    "fingerprint": "a7be8e15…",
    "embeddingModel": "text-embedding-3-small",
    "documentCount": 31,
    "createdAt": "…",
    "activatedAt": "…",
    "syncTrigger": "ddl_event"
  },
  "tables": [
    {
      "name": "orders",
      "description": "Customer orders (purchases, sales)…",
      "columns": [
        {
          "name": "status",
          "dataType": "text",
          "nullable": false,
          "isPrimaryKey": false,
          "references": null,
          "description": "Order lifecycle status…",
          "allowedValues": ["pending", "processing", "shipped", "completed", "cancelled", "refunded"]
        }
      ]
    }
  ],
  "relationships": ["orders.customer_id -> customers.id"],
  "glossaryTerms": ["Completed order", "Revenue"],
  "glossaryWarnings": [],
  "versions": [{ "version": 2, "status": "active" }, { "version": 1, "status": "superseded" }]
}
```

Each entry in `versions` has the same shape as `active`. `syncTrigger` says why the version was built: `manual`, `lazy` (first question), `ddl_event` (automatic, after a schema change), `reconcile` (automatic check on AI-service start or reconnect) or `model_change`. `glossaryWarnings` lists glossary terms that declare tables which no longer exist. If no index exists yet, the endpoint returns 404 `SCHEMA_NOT_INDEXED`; the first question builds the index automatically.

### `POST /schema/sync` (auth)
```json
{ "databaseId": "demo-db", "force": false }
```

Re-extracts the metadata and compares fingerprints:
- If nothing changed, it returns `status: "unchanged"` and makes no embedding calls.
- Otherwise it embeds the new documents and atomically publishes a new version, returning `status: "created"`.
- `force: true` re-embeds even when nothing changed.

Response:
```json
{
  "databaseId": "demo-db",
  "status": "created",
  "version": { "version": 3, "documentCount": 31 },
  "durationMs": 1840
}
```

`version` has the same shape as `active` above. Concurrent syncs of the same database are serialized.

In v0.2 any authenticated member of the tenant may sync; v1.0 restricts this to admins.

### `GET /analytics/query/:id` (auth)
Returns a stored Query. Malformed ids and other users' ids both return 404 `NOT_FOUND`.

### `GET /analytics/history?limit=20&cursor=<queryId>` (auth)
Returns your queries, newest first:

```json
{
  "items": [
    {
      "queryId": "…",
      "databaseId": "demo-db",
      "question": "…",
      "status": "completed",
      "rowCount": 11,
      "errorCode": null,
      "createdAt": "…"
    }
  ],
  "nextCursor": "…or null"
}
```

- `limit` must be between 1 and 100.
- To get the next page, pass `nextCursor` as `cursor`. Pagination is keyset-based, on `(created_at, id)`.

## Query object

```json
{
  "queryId": "fc24e6dc-…",
  "databaseId": "demo-db",
  "question": "Show monthly revenue for 2026",
  "status": "completed",
  "generatedSql": "SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month, …",
  "columns": ["month", "revenue"],
  "rows": [["2026-01", 7163.4], ["2026-02", 4870.12]],
  "rowCount": 11,
  "truncated": false,
  "explanation": "Revenue peaked in November at …",
  "chart": { "type": "line", "xAxis": "month", "yAxis": "revenue", "seriesKey": null },
  "executionTimeMs": 4,
  "totalTimeMs": 2310,
  "promptVersion": "v1",
  "model": "gpt-4.1-mini",
  "tokenUsage": { "inputTokens": 1180, "outputTokens": 95, "totalTokens": 1275 },
  "schemaContext": {
    "schemaVersionId": "…",
    "schemaVersion": 2,
    "tables": [
      { "name": "orders", "reason": "semantic", "score": 0.58 },
      { "name": "order_items", "reason": "definition", "score": null }
    ],
    "glossaryTerms": ["Revenue", "Time periods"],
    "relationships": ["order_items.order_id -> orders.id"]
  },
  "error": null,
  "createdAt": "2026-12-06T09:30:40.750Z",
  "completedAt": "2026-12-06T09:30:43.060Z"
}
```

**Rows** are arrays in column order rather than objects, so duplicate column names cannot collide.

**Number precision:** numeric values are JSON numbers. PostgreSQL `numeric` is converted to a double, which is fine for display but not for exact accounting.

**Chart** is one of:

| `chart.type` | Use |
|---|---|
| `bar` | category × measure |
| `line` | time × measure. With `seriesKey` set, the result is in long format: one line per value of that column. |
| `metric` | a single row of measures, shown as stat tiles |
| `table` | nothing chartable |

**`schemaContext`** is what the SQL generator was shown. It is `null` if the request failed before retrieval. Each table carries a `reason`:

| reason | meaning |
|---|---|
| `semantic` | matched the question; `score` is the cosine similarity of its best table or column document |
| `definition` | required by a retrieved business definition |
| `reference` | referenced by a strongly matching foreign-key column; holds the labels (e.g. category names) |
| `relationship` | a bridge table on the foreign-key path joining the others |

**Status** is one of `running`, `completed` or `failed`.

**When `status` is `failed`**, `error` is set. `generatedSql` is included if SQL was generated before the failure.

| `error.code` | Meaning |
|---|---|
| `SCHEMA_RETRIEVAL_FAILED` | The schema index could not be built or searched (embedding call, index store or metadata extraction) |
| `QUESTION_NOT_ANSWERABLE` | The model says the schema cannot answer the question. `message` is the model's short reason. |
| `SQL_GENERATION_FAILED` | The LLM call failed or returned unusable output |
| `LLM_RATE_LIMITED` | The LLM provider returned HTTP 429 after retries; retry after a short wait |
| `UNSAFE_SQL` | The generated SQL failed the pre-execution check, so it was never executed |
| `QUERY_EXECUTION_FAILED` | Postgres rejected the SQL. The message is generic; details are only in server logs. |
| `QUERY_TIMEOUT` | Exceeded `QUERY_TIMEOUT_MS` (default 5000 ms) |
| `DATABASE_UNAVAILABLE` | The analytics database cannot be reached |
| `DATABASE_NOT_CONFIGURED` | The AI service has no connection for this database id |
| `LLM_NOT_CONFIGURED` | `OPENAI_API_KEY` is not set on the AI service |
| `AI_SERVICE_UNAVAILABLE` | The API could not reach the AI service, or the call timed out or returned an invalid response |

## Internal API (AI service; not reachable from outside the Docker network)

### `POST /internal/v1/query`

Requires the header `x-internal-token: <AI_SERVICE_TOKEN>`; otherwise it returns 401.

**Request** (unknown fields are rejected with 422):
```json
{
  "request_id": "…",
  "tenant_id": "<uuid>",
  "user_id": "<uuid>",
  "database_id": "demo-db",
  "question": "…"
}
```

**Response** (`200` for both completed and failed outcomes):
```json
{
  "status": "completed",
  "sql": "…",
  "columns": [],
  "rows": [],
  "row_count": 0,
  "truncated": false,
  "explanation": "…",
  "chart": { "type": "bar", "x_axis": "…", "y_axis": "…", "series_key": null },
  "execution_time_ms": 3,
  "prompt_version": "v1",
  "model": "…",
  "token_usage": { "input_tokens": 0, "output_tokens": 0, "total_tokens": 0 },
  "schema_context": {
    "schema_version_id": "…",
    "schema_version": 2,
    "tables": [],
    "glossary_terms": [],
    "relationships": []
  },
  "error": null
}
```

### `POST /internal/v1/schema/sync`

Request:
```json
{ "tenant_id": "<uuid>", "database_id": "demo-db", "force": false }
```

Response (`200`):
```json
{
  "status": "created",
  "version": {
    "version_id": "…",
    "version": 1,
    "status": "active",
    "fingerprint": "…",
    "embedding_model": "…",
    "document_count": 31,
    "created_at": "…",
    "activated_at": "…"
  },
  "duration_ms": 0,
  "error": null
}
```

`status` is `created`, `unchanged` or `failed`. On `failed`, `version` is null and `error` is set.

### `GET /internal/v1/schema?tenant_id=<uuid>&database_id=demo-db`

Returns `{active, tables, relationships, glossary_terms, versions}`, or 404 if the database has not been indexed.

### `GET /health`
Liveness check; no token required.
