import { z } from 'zod';

const chartSchema = z.object({
  type: z.enum(['bar', 'line', 'metric', 'table']),
  x_axis: z.string().nullable(),
  y_axis: z.string().nullable(),
  series_key: z.string().nullable(),
});

const jsonValue: z.ZodType<unknown> = z.unknown();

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
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
});

export type AiQueryResponse = z.infer<typeof aiQueryResponseSchema>;

export interface AiQueryRequest {
  requestId: string;
  tenantId: string;
  userId: string;
  databaseId: string;
  question: string;
}

export class AiServiceError extends Error {}

export interface AiClient {
  runQuery(request: AiQueryRequest): Promise<AiQueryResponse>;
}

export class HttpAiClient implements AiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly timeoutMs: number,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async runQuery(request: AiQueryRequest): Promise<AiQueryResponse> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/internal/v1/query`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-token': this.token,
          'x-request-id': request.requestId,
        },
        body: JSON.stringify({
          request_id: request.requestId,
          tenant_id: request.tenantId,
          user_id: request.userId,
          database_id: request.databaseId,
          question: request.question,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const reason = (error as Error).name === 'TimeoutError' ? 'timeout' : 'network error';
      throw new AiServiceError(`AI service ${reason}`, { cause: error });
    }
    if (!response.ok) {
      throw new AiServiceError(`AI service responded with HTTP ${response.status}`);
    }
    const parsed = aiQueryResponseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
      throw new AiServiceError('AI service returned an invalid response');
    }
    return parsed.data;
  }
}
