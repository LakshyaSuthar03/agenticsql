import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AiServiceError, buildTestApp, DEMO_TENANT } from './helpers.js';

async function tokenFor(app: Parameters<typeof request>[0]) {
  const res = await request(app)
    .post('/api/v1/auth/register')
    .send({ email: 'ada@example.com', password: 'password123', name: 'Ada' });
  return { authorization: `Bearer ${res.body.data.token as string}` };
}

describe('schema', () => {
  it('requires authentication', async () => {
    const { app } = buildTestApp();
    expect((await request(app).get('/api/v1/schema?databaseId=demo-db')).status).toBe(401);
    expect((await request(app).post('/api/v1/schema/sync').send({ databaseId: 'demo-db' })).status).toBe(401);
  });

  it('returns the indexed schema for a tenant database', async () => {
    const { app, ai } = buildTestApp();
    const res = await request(app).get('/api/v1/schema?databaseId=demo-db').set(await tokenFor(app));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      databaseId: 'demo-db',
      active: {
        version: 2,
        status: 'active',
        embeddingModel: 'text-embedding-3-small',
        documentCount: 30,
        syncTrigger: 'ddl_event',
      },
      tables: [
        {
          name: 'orders',
          columns: [{ name: 'status', dataType: 'text', allowedValues: ['completed', 'cancelled'], isPrimaryKey: false }],
        },
      ],
      relationships: ['orders.customer_id -> customers.id'],
      glossaryTerms: ['Revenue'],
      glossaryWarnings: ["Glossary term 'Revenue' declares unknown table(s): sales"],
    });
    expect(ai.schemaCalls[0]).toMatchObject({ tenantId: DEMO_TENANT, databaseId: 'demo-db' });
  });

  it('reports a database that has not been indexed', async () => {
    const { app, ai } = buildTestApp();
    ai.schema = null;
    const res = await request(app).get('/api/v1/schema?databaseId=demo-db').set(await tokenFor(app));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('SCHEMA_NOT_INDEXED');
  });

  it('rejects databases outside the tenant before calling the AI service', async () => {
    const { app, ai } = buildTestApp();
    const headers = await tokenFor(app);
    expect((await request(app).get('/api/v1/schema?databaseId=other-db').set(headers)).status).toBe(404);
    expect((await request(app).post('/api/v1/schema/sync').set(headers).send({ databaseId: 'other-db' })).status).toBe(404);
    expect((await request(app).get('/api/v1/schema').set(headers)).status).toBe(400);
    expect(ai.schemaCalls).toHaveLength(0);
  });

  it('syncs with tenant scope and the force flag', async () => {
    const { app, ai } = buildTestApp();
    const res = await request(app)
      .post('/api/v1/schema/sync')
      .set(await tokenFor(app))
      .send({ databaseId: 'demo-db', force: true, tenantId: 'ignored' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'created', version: { version: 2 }, durationMs: 42 });
    expect(ai.schemaCalls[0]).toMatchObject({ tenantId: DEMO_TENANT, databaseId: 'demo-db', force: true });
  });

  it('maps sync failures and AI outages to clean errors', async () => {
    const { app, ai } = buildTestApp();
    const headers = await tokenFor(app);
    ai.syncResponse = {
      status: 'failed',
      version: null,
      duration_ms: 0,
      error: { code: 'LLM_NOT_CONFIGURED', message: 'The embedding provider is not configured.' },
    };
    const failed = await request(app).post('/api/v1/schema/sync').set(headers).send({ databaseId: 'demo-db' });
    expect(failed.status).toBe(502);
    expect(failed.body.error).toMatchObject({
      code: 'SCHEMA_SYNC_FAILED',
      message: 'The embedding provider is not configured.',
      details: { reason: 'LLM_NOT_CONFIGURED' },
    });

    ai.schema = new AiServiceError('down');
    const down = await request(app).get('/api/v1/schema?databaseId=demo-db').set(headers);
    expect(down.status).toBe(503);
    expect(down.body.error.code).toBe('AI_SERVICE_UNAVAILABLE');
  });
});
