import { describe, expect, it, vi } from 'vitest';
import { AiServiceError, HttpAiClient } from '../src/modules/analytics/aiClient.js';
import { completedAiResponse } from './helpers.js';

const request = {
  requestId: 'req-12345678',
  tenantId: 't',
  userId: 'u',
  databaseId: 'demo-db',
  question: 'Revenue?',
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('HttpAiClient', () => {
  it('sends the internal token and snake_case body', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(completedAiResponse));
    const client = new HttpAiClient('http://ai:8000', 'secret-token-123456', 1000, fetchMock);
    const result = await client.runQuery(request);
    expect(result.status).toBe('completed');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://ai:8000/internal/v1/query');
    expect((init?.headers as Record<string, string>)['x-internal-token']).toBe('secret-token-123456');
    expect(JSON.parse(String(init?.body))).toEqual({
      request_id: 'req-12345678',
      tenant_id: 't',
      user_id: 'u',
      database_id: 'demo-db',
      question: 'Revenue?',
    });
  });

  it('rejects non-2xx, invalid bodies and network errors', async () => {
    const cases: (() => Promise<Response>)[] = [
      async () => jsonResponse({ detail: 'nope' }, 401),
      async () => jsonResponse({ status: 'weird' }),
      async () => new Response('not json', { status: 200 }),
      async () => {
        throw new TypeError('fetch failed');
      },
    ];
    for (const impl of cases) {
      const client = new HttpAiClient('http://ai:8000', 'secret-token-123456', 1000, vi.fn(impl));
      await expect(client.runQuery(request)).rejects.toBeInstanceOf(AiServiceError);
    }
  });

  it('accepts responses from v0.1 services without schema_context', async () => {
    const { schema_context: _omit, ...legacy } = completedAiResponse;
    const client = new HttpAiClient('http://ai:8000', 'secret-token-123456', 1000, vi.fn(async () => jsonResponse(legacy)));
    expect((await client.runQuery(request)).schema_context).toBeNull();
  });

  it('maps a 404 schema lookup to null and sends scope as query params', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ detail: 'schema not indexed' }, 404));
    const client = new HttpAiClient('http://ai:8000', 'secret-token-123456', 1000, fetchMock);
    const scope = { requestId: 'req-12345678', tenantId: 't-1', databaseId: 'demo-db' };
    expect(await client.getSchema(scope)).toBeNull();
    expect(String(fetchMock.mock.calls[0]![0])).toBe('http://ai:8000/internal/v1/schema?tenant_id=t-1&database_id=demo-db');
  });

  it('times out', async () => {
    const slow: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    const client = new HttpAiClient('http://ai:8000', 'secret-token-123456', 20, slow);
    await expect(client.runQuery(request)).rejects.toThrow('AI service timeout');
  });
});
