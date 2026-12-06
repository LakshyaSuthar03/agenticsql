import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AiServiceError, buildTestApp, DEMO_TENANT } from './helpers.js';

async function signedUp(app: Parameters<typeof request>[0], email = 'ada@example.com') {
  const res = await request(app).post('/api/v1/auth/register').send({ email, password: 'password123', name: 'Ada' });
  return { token: res.body.data.token as string, userId: res.body.data.user.id as string };
}

const ask = (app: Parameters<typeof request>[0], token: string, body: object) =>
  request(app).post('/api/v1/analytics/query').set('authorization', `Bearer ${token}`).send(body);

describe('analytics', () => {
  it('requires authentication', async () => {
    const { app } = buildTestApp();
    const res = await request(app).post('/api/v1/analytics/query').send({ question: 'Revenue?', databaseId: 'demo-db' });
    expect(res.status).toBe(401);
  });

  it('lists the tenant databases', async () => {
    const { app } = buildTestApp();
    const { token } = await signedUp(app);
    const res = await request(app).get('/api/v1/analytics/databases').set('authorization', `Bearer ${token}`);
    expect(res.body.data.items).toEqual([{ id: 'demo-db', displayName: 'Demo E-commerce' }]);
  });

  it('runs a query and returns the result contract', async () => {
    const { app, ai } = buildTestApp();
    const { token, userId } = await signedUp(app);
    const res = await ask(app, token, { question: '  Revenue by category  ', databaseId: 'demo-db' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'completed',
      question: 'Revenue by category',
      generatedSql: expect.stringContaining('SELECT'),
      columns: ['category', 'revenue'],
      rows: [
        ['Books', 120.5],
        ['Toys', 80],
      ],
      rowCount: 2,
      explanation: 'Books led revenue.',
      chart: { type: 'bar', xAxis: 'category', yAxis: 'revenue', seriesKey: null },
      executionTimeMs: 12,
      promptVersion: 'v1',
      tokenUsage: { inputTokens: 900, outputTokens: 80, totalTokens: 980 },
      schemaContext: {
        schemaVersionId: '11111111-1111-4111-8111-111111111111',
        schemaVersion: 2,
        tables: [
          { name: 'categories', reason: 'semantic', score: 0.62 },
          { name: 'products', reason: 'relationship', score: null },
        ],
        glossaryTerms: ['Revenue'],
        relationships: ['products.category_id -> categories.id'],
      },
      error: null,
    });
    // Tenant and user identity come from the token, not the body.
    expect(ai.calls[0]).toMatchObject({ tenantId: DEMO_TENANT, userId, databaseId: 'demo-db' });
  });

  it('validates the question and database id', async () => {
    const { app, ai } = buildTestApp();
    const { token } = await signedUp(app);
    expect((await ask(app, token, { question: 'hi', databaseId: 'demo-db' })).status).toBe(400);
    expect((await ask(app, token, { question: 'x'.repeat(501), databaseId: 'demo-db' })).status).toBe(400);
    expect((await ask(app, token, { question: 'Revenue?', databaseId: 'DROP TABLE' })).status).toBe(400);
    expect(ai.calls).toHaveLength(0);
  });

  it('rejects databases outside the tenant', async () => {
    const { app, ai } = buildTestApp();
    const { token } = await signedUp(app);
    const res = await ask(app, token, { question: 'Revenue?', databaseId: 'other-db' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('DATABASE_NOT_FOUND');
    expect(ai.calls).toHaveLength(0);
  });

  it('records AI-reported failures with the query id', async () => {
    const { app, ai } = buildTestApp();
    ai.response = {
      ...ai.response as Exclude<typeof ai.response, Error>,
      status: 'failed',
      columns: [],
      rows: [],
      row_count: 0,
      chart: null,
      explanation: null,
      execution_time_ms: null,
      error: { code: 'QUERY_TIMEOUT', message: 'The query took longer than 5000 ms and was cancelled.' },
    };
    const { token } = await signedUp(app);
    const res = await ask(app, token, { question: 'Something slow', databaseId: 'demo-db' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('failed');
    expect(res.body.data.queryId).toBeTruthy();
    expect(res.body.data.error.code).toBe('QUERY_TIMEOUT');
    expect(res.body.data.generatedSql).toContain('SELECT');
  });

  it('marks the query failed when the AI service is down', async () => {
    const { app, ai, queries } = buildTestApp();
    ai.response = new AiServiceError('AI service timeout');
    const { token } = await signedUp(app);
    const res = await ask(app, token, { question: 'Revenue?', databaseId: 'demo-db' });
    expect(res.body.data.status).toBe('failed');
    expect(res.body.data.error).toEqual({
      code: 'AI_SERVICE_UNAVAILABLE',
      message: 'The AI service is unavailable. Please try again shortly.',
    });
    expect(queries.records[0]?.status).toBe('failed');
  });

  it('returns 500 without internals for unexpected errors', async () => {
    const { app, ai } = buildTestApp();
    ai.response = new Error('secret connection string postgres://x');
    const { token } = await signedUp(app);
    const res = await ask(app, token, { question: 'Revenue?', databaseId: 'demo-db' });
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('postgres://');
  });

  it("fetches a query by id, but not another user's", async () => {
    const { app } = buildTestApp();
    const ada = await signedUp(app, 'ada@example.com');
    const bob = await signedUp(app, 'bob@example.com');
    const { body } = await ask(app, ada.token, { question: 'Revenue?', databaseId: 'demo-db' });
    const id = body.data.queryId;

    const own = await request(app).get(`/api/v1/analytics/query/${id}`).set('authorization', `Bearer ${ada.token}`);
    expect(own.status).toBe(200);
    expect(own.body.data.queryId).toBe(id);

    const other = await request(app).get(`/api/v1/analytics/query/${id}`).set('authorization', `Bearer ${bob.token}`);
    expect(other.status).toBe(404);
    const malformed = await request(app).get('/api/v1/analytics/query/not-a-uuid').set('authorization', `Bearer ${ada.token}`);
    expect(malformed.status).toBe(404);
  });

  it('paginates history newest first, scoped to the user', async () => {
    const { app } = buildTestApp();
    const ada = await signedUp(app, 'ada@example.com');
    const bob = await signedUp(app, 'bob@example.com');
    for (const q of ['First question', 'Second question', 'Third question']) {
      await ask(app, ada.token, { question: q, databaseId: 'demo-db' });
    }
    await ask(app, bob.token, { question: 'Bob question', databaseId: 'demo-db' });

    const auth = { authorization: `Bearer ${ada.token}` };
    const page1 = await request(app).get('/api/v1/analytics/history?limit=2').set(auth);
    expect(page1.body.data.items.map((i: { question: string }) => i.question)).toEqual(['Third question', 'Second question']);
    expect(page1.body.data.nextCursor).toBeTruthy();

    const page2 = await request(app).get(`/api/v1/analytics/history?limit=2&cursor=${page1.body.data.nextCursor}`).set(auth);
    expect(page2.body.data.items.map((i: { question: string }) => i.question)).toEqual(['First question']);
    expect(page2.body.data.nextCursor).toBeNull();

    expect((await request(app).get('/api/v1/analytics/history?limit=500').set(auth)).status).toBe(400);
  });
});
