import type {
  AnalyticsDatabase,
  AuthResult,
  HistoryItem,
  QueryResult,
  SchemaInfo,
  SchemaSyncResult,
  User,
} from './types';

const TOKEN_KEY = 'querypilot.token';

// sessionStorage: survives reloads, cleared when the tab closes. The token never
// leaves this origin; see SECURITY.md for the trade-off versus httpOnly cookies.
export const tokenStore = {
  get: () => sessionStorage.getItem(TOKEN_KEY),
  set: (token: string) => sessionStorage.setItem(TOKEN_KEY, token),
  clear: () => sessionStorage.removeItem(TOKEN_KEY),
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
    readonly details?: { path: string; message: string }[],
  ) {
    super(message);
  }
}

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: (() => void) | null) => {
  onUnauthorized = fn;
};

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const token = tokenStore.get();
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check your connection.');
  }

  const payload = (await res.json().catch(() => null)) as
    | { success: true; data: T }
    | { success: false; error: { code: string; message: string; requestId?: string; details?: never } }
    | null;

  if (res.ok && payload?.success) return payload.data;
  if (res.status === 401 && token) onUnauthorized?.();
  if (payload && !payload.success) {
    const { code, message, requestId, details } = payload.error;
    throw new ApiError(res.status, code, message, requestId, details);
  }
  throw new ApiError(res.status, 'UNEXPECTED_RESPONSE', `Unexpected response (HTTP ${res.status})`);
}

export const api = {
  register: (input: { email: string; password: string; name: string }) =>
    request<AuthResult>('POST', '/auth/register', input),
  login: (input: { email: string; password: string }) => request<AuthResult>('POST', '/auth/login', input),
  me: () => request<{ user: User }>('GET', '/auth/me'),
  databases: () => request<{ items: AnalyticsDatabase[] }>('GET', '/analytics/databases'),
  runQuery: (input: { question: string; databaseId: string }) =>
    request<QueryResult>('POST', '/analytics/query', input),
  getQuery: (id: string) => request<QueryResult>('GET', `/analytics/query/${encodeURIComponent(id)}`),
  schema: (databaseId: string) => request<SchemaInfo>('GET', `/schema?databaseId=${encodeURIComponent(databaseId)}`),
  syncSchema: (databaseId: string, force = false) =>
    request<SchemaSyncResult>('POST', '/schema/sync', { databaseId, force }),
  history: (cursor?: string) =>
    request<{ items: HistoryItem[]; nextCursor: string | null }>(
      'GET',
      `/analytics/history?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    ),
};
