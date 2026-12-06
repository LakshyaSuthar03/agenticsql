import { z } from 'zod';

const chartSchema = z.object({
  type: z.enum(['bar', 'line', 'metric', 'table']),
  x_axis: z.string().nullable(),
  y_axis: z.string().nullable(),
  series_key: z.string().nullable(),
});

const jsonValue: z.ZodType<unknown> = z.unknown();

const schemaContextSchema = z.object({
  schema_version_id: z.uuid(),
  schema_version: z.number().int().positive(),
  tables: z.array(
    z.object({ name: z.string(), reason: z.enum(['semantic', 'definition', 'reference', 'relationship']), score: z.number().nullable() }),
  ),
  glossary_terms: z.array(z.string()),
  relationships: z.array(z.string()),
});

// The AI service is internal but its output is still validated before it is
// stored or returned.
export const aiQueryResponseSchema = z.object({
  status: z.enum(['completed', 'failed']),
  sql: z.string().nullable(),
  columns: z.array(z.string()),
  rows: z.array(z.array(jsonValue)),
  row_count: z.number().int().nonnegative(),
  truncated: z.boolean(),
  explanation: z.string().nullable(),
  chart: chartSchema.nullable(),
  execution_time_ms: z.number().int().nonnegative().nullable(),
  prompt_version: z.string(),
  model: z.string(),
  token_usage: z.object({
    input_tokens: z.number().int(),
    output_tokens: z.number().int(),
    total_tokens: z.number().int(),
  }),
  schema_context: schemaContextSchema.nullable().default(null),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
});

const versionSchema = z.object({
  version_id: z.uuid(),
  version: z.number().int(),
  status: z.string(),
  fingerprint: z.string(),
  embedding_model: z.string(),
  document_count: z.number().int(),
  created_at: z.string(),
  activated_at: z.string().nullable(),
  sync_trigger: z.string().default('manual'),
});

export const aiSyncResponseSchema = z.object({
  status: z.enum(['created', 'unchanged', 'failed']),
  version: versionSchema.nullable(),
  duration_ms: z.number().int(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
});

const columnSchema = z.object({
  name: z.string(),
  data_type: z.string(),
  nullable: z.boolean(),
  description: z.string().nullable(),
  is_primary_key: z.boolean(),
  references: z.string().nullable(),
  allowed_values: z.array(z.string()),
});

export const aiSchemaInfoSchema = z.object({
  active: versionSchema,
  tables: z.array(z.object({ name: z.string(), description: z.string().nullable(), columns: z.array(columnSchema) })),
  relationships: z.array(z.string()),
  glossary_terms: z.array(z.string()),
  glossary_warnings: z.array(z.string()).default([]),
  versions: z.array(versionSchema),
});

export type AiSchemaVersion = z.infer<typeof versionSchema>;
export type AiSyncResponse = z.infer<typeof aiSyncResponseSchema>;
export type AiSchemaInfo = z.infer<typeof aiSchemaInfoSchema>;
export type AiQueryResponse = z.infer<typeof aiQueryResponseSchema>;

export interface AiQueryRequest {
  requestId: string;
  tenantId: string;
  userId: string;
  databaseId: string;
  question: string;
}

export class AiServiceError extends Error {}

export interface AiScope {
  requestId: string;
  tenantId: string;
  databaseId: string;
}

export interface AiClient {
  runQuery(request: AiQueryRequest): Promise<AiQueryResponse>;
  syncSchema(scope: AiScope, force: boolean): Promise<AiSyncResponse>;
  /** null when the database has not been indexed yet. */
  getSchema(scope: AiScope): Promise<AiSchemaInfo | null>;
}

export class HttpAiClient implements AiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly timeoutMs: number,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  runQuery(request: AiQueryRequest): Promise<AiQueryResponse> {
    return this.call(
      'POST',
      '/internal/v1/query',
      request.requestId,
      {
        request_id: request.requestId,
        tenant_id: request.tenantId,
        user_id: request.userId,
        database_id: request.databaseId,
        question: request.question,
      },
      aiQueryResponseSchema,
    ) as Promise<AiQueryResponse>;
  }

  syncSchema(scope: AiScope, force: boolean): Promise<AiSyncResponse> {
    return this.call(
      'POST',
      '/internal/v1/schema/sync',
      scope.requestId,
      { tenant_id: scope.tenantId, database_id: scope.databaseId, force },
      aiSyncResponseSchema,
    ) as Promise<AiSyncResponse>;
  }

  async getSchema(scope: AiScope): Promise<AiSchemaInfo | null> {
    const params = new URLSearchParams({ tenant_id: scope.tenantId, database_id: scope.databaseId });
    return (await this.call('GET', `/internal/v1/schema?${params}`, scope.requestId, undefined, aiSchemaInfoSchema, {
      allowNotFound: true,
    })) as AiSchemaInfo | null;
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    requestId: string,
    body: unknown,
    schema: z.ZodType,
    opts: { allowNotFound?: boolean } = {},
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-internal-token': this.token,
          'x-request-id': requestId,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const reason = (error as Error).name === 'TimeoutError' ? 'timeout' : 'network error';
      throw new AiServiceError(`AI service ${reason}`, { cause: error });
    }
    if (opts.allowNotFound && response.status === 404) return null;
    if (!response.ok) {
      throw new AiServiceError(`AI service responded with HTTP ${response.status}`);
    }
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
      throw new AiServiceError('AI service returned an invalid response');
    }
    return parsed.data;
  }
}
