import type { Logger } from 'pino';
import { AppError } from '../../lib/errors.js';
import type { AuthContext } from '../../types.js';
import { AiServiceError, type AiClient, type AiQueryResponse } from './aiClient.js';
import type { DatabaseRepository, QueryOutcome, QueryRecord, QueryRepository } from './repository.js';

export class AnalyticsService {
  constructor(
    private readonly queries: QueryRepository,
    private readonly databases: DatabaseRepository,
    private readonly ai: AiClient,
  ) {}

  /**
   * Runs a question end to end. Failures after the query row exists (LLM,
   * execution, AI service down) are recorded on the query and returned with
   * status "failed" rather than thrown, so the client always gets a queryId.
   */
  async runQuery(
    auth: AuthContext,
    input: { question: string; databaseId: string },
    requestId: string,
    log: Logger,
  ): Promise<QueryRecord> {
    const database = await this.databases.findForTenant(auth.tenantId, input.databaseId);
    if (!database) {
      throw new AppError(404, 'DATABASE_NOT_FOUND', 'Database not found');
    }

    const record = await this.queries.createRunning({
      tenantId: auth.tenantId,
      userId: auth.userId,
      databaseId: database.id,
      question: input.question,
    });
    const started = Date.now();

    let outcome: QueryOutcome;
    try {
      const result = await this.ai.runQuery({
        requestId,
        tenantId: auth.tenantId,
        userId: auth.userId,
        databaseId: database.id,
        question: input.question,
      });
      outcome = fromAi(result, Date.now() - started);
    } catch (error) {
      if (!(error instanceof AiServiceError)) throw error;
      log.error({ err: error, queryId: record.id }, 'ai service call failed');
      outcome = {
        ...emptyOutcome(Date.now() - started),
        status: 'failed',
        errorCode: 'AI_SERVICE_UNAVAILABLE',
        errorMessage: 'The AI service is unavailable. Please try again shortly.',
      };
    }

    const finished = await this.queries.finish(record.id, outcome);
    log.info(
      {
        queryId: finished.id,
        status: finished.status,
        errorCode: finished.errorCode,
        rowCount: finished.rowCount,
        executionTimeMs: finished.executionTimeMs,
        totalTimeMs: finished.totalTimeMs,
        totalTokens: finished.tokenUsage?.totalTokens,
      },
      'analytics query finished',
    );
    return finished;
  }
}

function emptyOutcome(totalTimeMs: number): Omit<QueryOutcome, 'status'> {
  return {
    generatedSql: null,
    columns: [],
    rows: [],
    rowCount: null,
    truncated: false,
    explanation: null,
    chart: null,
    errorCode: null,
    errorMessage: null,
    executionTimeMs: null,
    totalTimeMs,
    promptVersion: null,
    model: null,
    tokenUsage: null,
    schemaContext: null,
  };
}

function fromAi(r: AiQueryResponse, totalTimeMs: number): QueryOutcome {
  return {
    status: r.status,
    generatedSql: r.sql,
    columns: r.columns,
    rows: r.rows as unknown[][],
    rowCount: r.status === 'completed' ? r.row_count : null,
    truncated: r.truncated,
    explanation: r.explanation,
    chart: r.chart
      ? { type: r.chart.type, xAxis: r.chart.x_axis, yAxis: r.chart.y_axis, seriesKey: r.chart.series_key }
      : null,
    errorCode: r.error?.code ?? null,
    errorMessage: r.error?.message ?? null,
    executionTimeMs: r.execution_time_ms,
    totalTimeMs,
    promptVersion: r.prompt_version,
    model: r.model,
    tokenUsage: {
      inputTokens: r.token_usage.input_tokens,
      outputTokens: r.token_usage.output_tokens,
      totalTokens: r.token_usage.total_tokens,
    },
    schemaContext: r.schema_context
      ? {
          schemaVersionId: r.schema_context.schema_version_id,
          schemaVersion: r.schema_context.schema_version,
          tables: r.schema_context.tables,
          glossaryTerms: r.schema_context.glossary_terms,
          relationships: r.schema_context.relationships,
        }
      : null,
  };
}
