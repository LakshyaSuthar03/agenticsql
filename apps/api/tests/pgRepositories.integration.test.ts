// Runs the Postgres repositories against the real app database.
// Requires TEST_APP_DATABASE_URL (qp_app on querypilot_app); skipped otherwise.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, type Pool } from '../src/db/pool.js';
import { PgDatabaseRepository, PgQueryRepository } from '../src/modules/analytics/repository.js';
import { EmailTakenError, PgUserRepository } from '../src/modules/auth/repository.js';
import { DEMO_TENANT } from './helpers.js';

const url = process.env.TEST_APP_DATABASE_URL;

describe.skipIf(!url)('Postgres repositories', () => {
  let pool: Pool;
  const emails: string[] = [];

  beforeAll(() => {
    pool = createPool(url as string);
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query('DELETE FROM queries WHERE user_id IN (SELECT id FROM users WHERE email = ANY($1))', [emails]);
    await pool.query('DELETE FROM users WHERE email = ANY($1)', [emails]);
    await pool.end();
  });

  const newUser = async () => {
    const email = `it-${randomUUID()}@example.com`;
    emails.push(email);
    return new PgUserRepository(pool).create({ tenantSlug: 'demo', email, name: 'IT', passwordHash: 'x' });
  };

  it('creates and finds users, enforcing unique email', async () => {
    const users = new PgUserRepository(pool);
    const user = await newUser();
    expect(user.tenantId).toBe(DEMO_TENANT);
    expect((await users.findByEmail(user.email))?.passwordHash).toBe('x');
    expect((await users.findById(user.id))?.email).toBe(user.email);
    await expect(
      users.create({ tenantSlug: 'demo', email: user.email, name: 'dup', passwordHash: 'x' }),
    ).rejects.toBeInstanceOf(EmailTakenError);
    await expect(
      users.create({ tenantSlug: 'missing', email: `x-${randomUUID()}@example.com`, name: 'x', passwordHash: 'x' }),
    ).rejects.toThrow('tenant not found');
  });

  it('scopes databases to the tenant', async () => {
    const dbs = new PgDatabaseRepository(pool);
    expect(await dbs.findForTenant(DEMO_TENANT, 'demo-db')).toEqual({ id: 'demo-db', displayName: 'Demo E-commerce' });
    expect(await dbs.findForTenant(randomUUID(), 'demo-db')).toBeNull();
  });

  it('stores, scopes and paginates queries', async () => {
    const queries = new PgQueryRepository(pool);
    const user = await newUser();
    const other = await newUser();
    const scope = { tenantId: user.tenantId, userId: user.id };

    const ids: string[] = [];
    for (const question of ['q1', 'q2', 'q3']) {
      const rec = await queries.createRunning({ ...scope, databaseId: 'demo-db', question });
      ids.push(rec.id);
    }
    const finished = await queries.finish(ids[2] as string, {
      status: 'completed',
      generatedSql: 'SELECT 1',
      columns: ['a', 'b'],
      rows: [[1, 'x'], [2.5, null]],
      rowCount: 2,
      truncated: false,
      explanation: 'ok',
      chart: { type: 'bar', xAxis: 'b', yAxis: 'a', seriesKey: null },
      errorCode: null,
      errorMessage: null,
      executionTimeMs: 3,
      totalTimeMs: 10,
      promptVersion: 'v1',
      model: 'm',
      tokenUsage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
      schemaContext: null,
    });
    expect(finished.rows).toEqual([[1, 'x'], [2.5, null]]);
    expect(finished.chart?.type).toBe('bar');
    expect(finished.completedAt).toBeInstanceOf(Date);

    expect(await queries.findForUser({ tenantId: other.tenantId, userId: other.id }, ids[0] as string)).toBeNull();

    const page1 = await queries.listForUser(scope, { limit: 2 });
    expect(page1.map((q) => q.question)).toEqual(['q3', 'q2']);
    const page2 = await queries.listForUser(scope, { limit: 2, afterId: page1[1]?.id });
    expect(page2.map((q) => q.question)).toEqual(['q1']);
  });
});
