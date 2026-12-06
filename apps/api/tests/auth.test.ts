import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildTestApp, DEMO_TENANT, testConfig } from './helpers.js';

const creds = { email: 'Ada@Example.com', password: 'correct-horse', name: 'Ada' };

describe('auth', () => {
  it('reports health without auth', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { status: 'ok' } });
  });

  it('registers into the default tenant and returns a token', async () => {
    const { app } = buildTestApp();
    const res = await request(app).post('/api/v1/auth/register').send(creds);
    expect(res.status).toBe(201);
    expect(res.body.data.user).toMatchObject({ email: 'ada@example.com', name: 'Ada', tenantId: DEMO_TENANT });
    expect(res.body.data.user.passwordHash).toBeUndefined();
    const claims = jwt.verify(res.body.data.token, testConfig.jwt.secret) as jwt.JwtPayload;
    expect(claims.tid).toBe(DEMO_TENANT);
  });

  it('ignores a tenant supplied by the client', async () => {
    const { app } = buildTestApp();
    const res = await request(app).post('/api/v1/auth/register').send({ ...creds, tenantId: 'evil' });
    expect(res.status).toBe(201);
    expect(res.body.data.user.tenantId).toBe(DEMO_TENANT);
  });

  it('rejects duplicate emails case-insensitively', async () => {
    const { app } = buildTestApp();
    await request(app).post('/api/v1/auth/register').send(creds);
    const res = await request(app).post('/api/v1/auth/register').send({ ...creds, email: 'ADA@example.com' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('validates the body', async () => {
    const { app } = buildTestApp();
    const res = await request(app).post('/api/v1/auth/register').send({ email: 'nope', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.requestId).toBeTruthy();
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(['email', 'name', 'password']);
  });

  it('rejects malformed JSON with a clean error', async () => {
    const { app } = buildTestApp();
    const res = await request(app).post('/api/v1/auth/login').set('content-type', 'application/json').send('{bad');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('logs in with the right password only, with the same error for unknown emails', async () => {
    const { app } = buildTestApp();
    await request(app).post('/api/v1/auth/register').send(creds);
    const ok = await request(app).post('/api/v1/auth/login').send({ email: 'ada@example.com', password: creds.password });
    expect(ok.status).toBe(200);
    expect(ok.body.data.token).toBeTruthy();

    const wrong = await request(app).post('/api/v1/auth/login').send({ email: 'ada@example.com', password: 'wrong-pass' });
    const unknown = await request(app).post('/api/v1/auth/login').send({ email: 'bob@example.com', password: 'wrong-pass' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  it('returns the current user for a valid token only', async () => {
    const { app } = buildTestApp();
    const { body } = await request(app).post('/api/v1/auth/register').send(creds);
    const me = await request(app).get('/api/v1/auth/me').set('authorization', `Bearer ${body.data.token}`);
    expect(me.status).toBe(200);
    expect(me.body.data.user.email).toBe('ada@example.com');

    expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/me').set('authorization', 'Bearer junk')).status).toBe(401);
    const forged = jwt.sign({ tid: DEMO_TENANT, role: 'admin' }, 'another-secret-another-secret-12345', {
      subject: body.data.user.id,
      issuer: 'querypilot-api',
      audience: 'querypilot-web',
    });
    expect((await request(app).get('/api/v1/auth/me').set('authorization', `Bearer ${forged}`)).status).toBe(401);
  });

  it('returns 404 envelope for unknown routes', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
