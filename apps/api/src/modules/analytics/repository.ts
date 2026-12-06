import type { Pool } from '../../db/pool.js';

export type QueryStatus = 'running' | 'completed' | 'failed';

export interface ChartSpec {
  type: 'bar' | 'line' | 'metric' | 'table';
  xAxis: string | null;
  yAxis: string | null;
  seriesKey: string | null;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface SchemaContext {
  schemaVersionId: string;
  schemaVersion: number;
  tables: { name: string; reason: 'semantic' | 'definition' | 'reference' | 'relationship'; score: number | null }[];
  glossaryTerms: string[];
  relationships: string[];
}

export interface QueryRecord {
  id: string;
  tenantId: string;
  userId: string;
  databaseId: string;
  question: string;
  status: QueryStatus;
  generatedSql: string | null;
  columns: string[];
  rows: unknown[][];
  rowCount: number | null;
  truncated: boolean;
  explanation: string | null;
  chart: ChartSpec | null;
  errorCode: string | null;
  errorMessage: string | null;
  executionTimeMs: number | null;
  totalTimeMs: number | null;
  promptVersion: string | null;
  model: string | null;
  tokenUsage: TokenUsage | null;
  schemaContext: SchemaContext | null;
  createdAt: Date;
  completedAt: Date | null;
}

export type QueryOutcome = Pick<
  QueryRecord,
  | 'generatedSql'
  | 'columns'
  | 'rows'
  | 'rowCount'
  | 'truncated'
  | 'explanation'
  | 'chart'
  | 'errorCode'
  | 'errorMessage'
  | 'executionTimeMs'
  | 'totalTimeMs'
  | 'promptVersion'
  | 'model'
  | 'tokenUsage'
  | 'schemaContext'
> & { status: Exclude<QueryStatus, 'running'> };

export interface QueryScope {
  tenantId: string;
  userId: string;
}

export interface QueryRepository {
  createRunning(input: QueryScope & { databaseId: string; question: string }): Promise<QueryRecord>;
  finish(id: string, outcome: QueryOutcome): Promise<QueryRecord>;
  /** Returns null unless the query belongs to this tenant and user. */
  findForUser(scope: QueryScope, id: string): Promise<QueryRecord | null>;
  /** Newest first. `afterId` is the last id of the previous page. */
  listForUser(scope: QueryScope, opts: { limit: number; afterId?: string }): Promise<QueryRecord[]>;
}

export interface AnalyticsDatabase {
  id: string;
  displayName: string;
}

export interface DatabaseRepository {
  listForTenant(tenantId: string): Promise<AnalyticsDatabase[]>;
  findForTenant(tenantId: string, id: string): Promise<AnalyticsDatabase | null>;
}

interface QueryRow {
  id: string;
  tenant_id: string;
  user_id: string;
  database_id: string;
  question: string;
  status: QueryStatus;
  generated_sql: string | null;
  columns: string[] | null;
  rows: unknown[][] | null;
  row_count: number | null;
  truncated: boolean;
  explanation: string | null;
  chart: ChartSpec | null;
  error_code: string | null;
  error_message: string | null;
  execution_time_ms: number | null;
  total_time_ms: number | null;
  prompt_version: string | null;
  model: string | null;
  token_usage: TokenUsage | null;
  schema_context: SchemaContext | null;
  created_at: Date;
  completed_at: Date | null;
}

const toRecord = (r: QueryRow): QueryRecord => ({
  id: r.id,
  tenantId: r.tenant_id,
  userId: r.user_id,
  databaseId: r.database_id,
  question: r.question,
  status: r.status,
  generatedSql: r.generated_sql,
  columns: r.columns ?? [],
  rows: r.rows ?? [],
  rowCount: r.row_count,
  truncated: r.truncated,
  explanation: r.explanation,
  chart: r.chart,
  errorCode: r.error_code,
  errorMessage: r.error_message,
  executionTimeMs: r.execution_time_ms,
  totalTimeMs: r.total_time_ms,
  promptVersion: r.prompt_version,
  model: r.model,
  tokenUsage: r.token_usage,
  schemaContext: r.schema_context,
  createdAt: r.created_at,
  completedAt: r.completed_at,
});

export class PgQueryRepository implements QueryRepository {
  constructor(private readonly pool: Pool) {}

  async createRunning(input: QueryScope & { databaseId: string; question: string }) {
    const { rows } = await this.pool.query<QueryRow>(
      `INSERT INTO queries (tenant_id, user_id, database_id, question, status)
       VALUES ($1, $2, $3, $4, 'running') RETURNING *`,
      [input.tenantId, input.userId, input.databaseId, input.question],
    );
    return toRecord(rows[0] as QueryRow);
  }

  async finish(id: string, o: QueryOutcome) {
    const { rows } = await this.pool.query<QueryRow>(
      `UPDATE queries SET
         status = $2, generated_sql = $3, columns = $4, rows = $5, row_count = $6,
         truncated = $7, explanation = $8, chart = $9, error_code = $10, error_message = $11,
         execution_time_ms = $12, total_time_ms = $13, prompt_version = $14, model = $15,
         token_usage = $16, schema_version_id = $17, schema_context = $18, completed_at = now()
       WHERE id = $1 RETURNING *`,
      [
        id,
        o.status,
        o.generatedSql,
        JSON.stringify(o.columns),
        JSON.stringify(o.rows),
        o.rowCount,
        o.truncated,
        o.explanation,
        o.chart ? JSON.stringify(o.chart) : null,
        o.errorCode,
        o.errorMessage,
        o.executionTimeMs,
        o.totalTimeMs,
        o.promptVersion,
        o.model,
        o.tokenUsage ? JSON.stringify(o.tokenUsage) : null,
        o.schemaContext?.schemaVersionId ?? null,
        o.schemaContext ? JSON.stringify(o.schemaContext) : null,
      ],
    );
    if (!rows[0]) throw new Error(`query ${id} not found`);
    return toRecord(rows[0]);
  }

  async findForUser(scope: QueryScope, id: string) {
    const { rows } = await this.pool.query<QueryRow>(
      'SELECT * FROM queries WHERE id = $1 AND tenant_id = $2 AND user_id = $3',
      [id, scope.tenantId, scope.userId],
    );
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async listForUser(scope: QueryScope, opts: { limit: number; afterId?: string }) {
    // Keyset pagination on (created_at, id). The cursor row is looked up inside the
    // same tenant/user scope, so a foreign id simply yields the first page's filter.
    const { rows } = await this.pool.query<QueryRow>(
      `SELECT q.* FROM queries q
       WHERE q.tenant_id = $1 AND q.user_id = $2
         AND ($3::uuid IS NULL OR (q.created_at, q.id) < (
           SELECT c.created_at, c.id FROM queries c
           WHERE c.id = $3 AND c.tenant_id = $1 AND c.user_id = $2))
       ORDER BY q.created_at DESC, q.id DESC
       LIMIT $4`,
      [scope.tenantId, scope.userId, opts.afterId ?? null, opts.limit],
    );
    return rows.map(toRecord);
  }
}

export class PgDatabaseRepository implements DatabaseRepository {
  constructor(private readonly pool: Pool) {}

  async listForTenant(tenantId: string) {
    const { rows } = await this.pool.query<{ id: string; display_name: string }>(
      'SELECT id, display_name FROM databases WHERE tenant_id = $1 ORDER BY display_name',
      [tenantId],
    );
    return rows.map((r) => ({ id: r.id, displayName: r.display_name }));
  }

  async findForTenant(tenantId: string, id: string) {
    const { rows } = await this.pool.query<{ id: string; display_name: string }>(
      'SELECT id, display_name FROM databases WHERE tenant_id = $1 AND id = $2',
      [tenantId, id],
    );
    return rows[0] ? { id: rows[0].id, displayName: rows[0].display_name } : null;
  }
}
