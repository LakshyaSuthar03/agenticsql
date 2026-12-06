import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import {
  AiServiceError,
  type AiClient,
  type AiQueryRequest,
  type AiQueryResponse,
  type AiSchemaInfo,
  type AiScope,
  type AiSyncResponse,
} from '../src/modules/analytics/aiClient.js';
import type {
  AnalyticsDatabase,
  DatabaseRepository,
  QueryOutcome,
  QueryRecord,
  QueryRepository,
  QueryScope,
} from '../src/modules/analytics/repository.js';
import { EmailTakenError, type User, type UserRepository, type UserWithPassword } from '../src/modules/auth/repository.js';

export const DEMO_TENANT = '00000000-0000-4000-8000-000000000001';
export const OTHER_TENANT = '00000000-0000-4000-8000-000000000002';

export const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://unused',
  JWT_SECRET: 'x'.repeat(40),
  AI_SERVICE_URL: 'http://ai.invalid',
  AI_SERVICE_TOKEN: 't'.repeat(20),
  BCRYPT_ROUNDS: '4',
  LOG_LEVEL: 'silent',
});

export class MemoryUsers implements UserRepository {
  readonly users: UserWithPassword[] = [];
  tenants: Record<string, string> = { demo: DEMO_TENANT, other: OTHER_TENANT };

  async findByEmail(email: string) {
    return this.users.find((u) => u.email === email) ?? null;
  }
  async findById(id: string): Promise<User | null> {
    return this.users.find((u) => u.id === id) ?? null;
  }
  async create(input: { tenantSlug: string; email: string; name: string; passwordHash: string }) {
    if (this.users.some((u) => u.email === input.email)) throw new EmailTakenError();
    const tenantId = this.tenants[input.tenantSlug];
    if (!tenantId) throw new Error('tenant not found');
    const user: UserWithPassword = {
      id: randomUUID(),
      tenantId,
      email: input.email,
      name: input.name,
      role: 'analyst',
      createdAt: new Date(),
      passwordHash: input.passwordHash,
    };
    this.users.push(user);
    return user;
  }
}

export class MemoryQueries implements QueryRepository {
  readonly records: QueryRecord[] = [];
  private clock = Date.UTC(2026, 0, 1);

  async createRunning(input: QueryScope & { databaseId: string; question: string }) {
    this.clock += 1000;
    const record: QueryRecord = {
      id: randomUUID(),
      ...input,
      status: 'running',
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
      totalTimeMs: null,
      promptVersion: null,
      model: null,
      tokenUsage: null,
      schemaContext: null,
      createdAt: new Date(this.clock),
      completedAt: null,
    };
    this.records.push(record);
    return record;
  }
  async finish(id: string, outcome: QueryOutcome) {
    const record = this.records.find((r) => r.id === id);
    if (!record) throw new Error('missing');
    Object.assign(record, outcome, { completedAt: new Date() });
    return record;
  }
  async findForUser(scope: QueryScope, id: string) {
    return this.records.find((r) => r.id === id && r.tenantId === scope.tenantId && r.userId === scope.userId) ?? null;
  }
  async listForUser(scope: QueryScope, opts: { limit: number; afterId?: string }) {
    const mine = this.records
      .filter((r) => r.tenantId === scope.tenantId && r.userId === scope.userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const start = opts.afterId ? mine.findIndex((r) => r.id === opts.afterId) + 1 : 0;
    return mine.slice(start, start + opts.limit);
  }
}

export class MemoryDatabases implements DatabaseRepository {
  constructor(private readonly byTenant: Record<string, AnalyticsDatabase[]> = { [DEMO_TENANT]: [{ id: 'demo-db', displayName: 'Demo E-commerce' }] }) {}
  async listForTenant(tenantId: string) {
    return this.byTenant[tenantId] ?? [];
  }
  async findForTenant(tenantId: string, id: string) {
    return (this.byTenant[tenantId] ?? []).find((d) => d.id === id) ?? null;
  }
}

export const completedAiResponse: AiQueryResponse = {
  status: 'completed',
  sql: 'SELECT c.name AS category, SUM(o.total_amount) AS revenue FROM ...',
  columns: ['category', 'revenue'],
  rows: [
    ['Books', 120.5],
    ['Toys', 80],
  ],
  row_count: 2,
  truncated: false,
  explanation: 'Books led revenue.',
  chart: { type: 'bar', x_axis: 'category', y_axis: 'revenue', series_key: null },
  execution_time_ms: 12,
  prompt_version: 'v1',
  model: 'gpt-test',
  token_usage: { input_tokens: 900, output_tokens: 80, total_tokens: 980 },
  schema_context: {
    schema_version_id: '11111111-1111-4111-8111-111111111111',
    schema_version: 2,
    tables: [
      { name: 'categories', reason: 'semantic', score: 0.62 },
      { name: 'products', reason: 'relationship', score: null },
    ],
    glossary_terms: ['Revenue'],
    relationships: ['products.category_id -> categories.id'],
  },
  error: null,
};

export const schemaVersion = {
  version_id: '11111111-1111-4111-8111-111111111111',
  version: 2,
  status: 'active',
  fingerprint: 'abc123',
  embedding_model: 'text-embedding-3-small',
  document_count: 30,
  created_at: '2026-12-06T10:00:00Z',
  activated_at: '2026-12-06T10:00:00Z',
  sync_trigger: 'ddl_event',
};

export const schemaInfo: AiSchemaInfo = {
  active: schemaVersion,
  tables: [
    {
      name: 'orders',
      description: 'Customer orders.',
      columns: [
        {
          name: 'status',
          data_type: 'text',
          nullable: false,
          description: 'Order status.',
          is_primary_key: false,
          references: null,
          allowed_values: ['completed', 'cancelled'],
        },
      ],
    },
  ],
  relationships: ['orders.customer_id -> customers.id'],
  glossary_terms: ['Revenue'],
  glossary_warnings: ["Glossary term 'Revenue' declares unknown table(s): sales"],
  versions: [schemaVersion],
};

export class FakeAi implements AiClient {
  readonly calls: AiQueryRequest[] = [];
  readonly schemaCalls: (AiScope & { force?: boolean })[] = [];
  response: AiQueryResponse | Error = completedAiResponse;
  syncResponse: AiSyncResponse | Error = { status: 'created', version: schemaVersion, duration_ms: 42, error: null };
  schema: AiSchemaInfo | null | Error = schemaInfo;

  async runQuery(request: AiQueryRequest) {
    this.calls.push(request);
    if (this.response instanceof Error) throw this.response;
    return this.response;
  }

  async syncSchema(scope: AiScope, force: boolean) {
    this.schemaCalls.push({ ...scope, force });
    if (this.syncResponse instanceof Error) throw this.syncResponse;
    return this.syncResponse;
  }

  async getSchema(scope: AiScope) {
    this.schemaCalls.push(scope);
    if (this.schema instanceof Error) throw this.schema;
    return this.schema;
  }
}

export function buildTestApp() {
  const deps = {
    config: testConfig,
    logger: pino({ level: 'silent' }),
    users: new MemoryUsers(),
    queries: new MemoryQueries(),
    databases: new MemoryDatabases(),
    ai: new FakeAi(),
  };
  return { app: createApp(deps), ...deps };
}

export { AiServiceError };
