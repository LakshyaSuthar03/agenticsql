import { Router } from 'express';
import { z } from 'zod';
import { notFound } from '../../lib/errors.js';
import { sendData } from '../../lib/http.js';
import { authOf } from '../../middleware/auth.js';
import type { DatabaseRepository, QueryRecord, QueryRepository } from './repository.js';
import type { AnalyticsService } from './service.js';

const querySchema = z.object({
  question: z.string().trim().min(3, 'Question must be at least 3 characters').max(500),
  databaseId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'Invalid database id'),
});

const historySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.uuid().optional(),
});

const idSchema = z.uuid();

export const toQueryDto = (q: QueryRecord) => ({
  queryId: q.id,
  databaseId: q.databaseId,
  question: q.question,
  status: q.status,
  generatedSql: q.generatedSql,
  columns: q.columns,
  rows: q.rows,
  rowCount: q.rowCount,
  truncated: q.truncated,
  explanation: q.explanation,
  chart: q.chart,
  executionTimeMs: q.executionTimeMs,
  totalTimeMs: q.totalTimeMs,
  promptVersion: q.promptVersion,
  model: q.model,
  tokenUsage: q.tokenUsage,
  schemaContext: q.schemaContext,
  error: q.errorCode ? { code: q.errorCode, message: q.errorMessage ?? '' } : null,
  createdAt: q.createdAt.toISOString(),
  completedAt: q.completedAt?.toISOString() ?? null,
});

const toHistoryItem = (q: QueryRecord) => ({
  queryId: q.id,
  databaseId: q.databaseId,
  question: q.question,
  status: q.status,
  rowCount: q.rowCount,
  errorCode: q.errorCode,
  createdAt: q.createdAt.toISOString(),
});

export function analyticsRouter(
  service: AnalyticsService,
  queries: QueryRepository,
  databases: DatabaseRepository,
): Router {
  const router = Router();

  router.get('/databases', async (req, res) => {
    sendData(res, { items: await databases.listForTenant(authOf(req).tenantId) });
  });

  router.post('/query', async (req, res) => {
    const body = querySchema.parse(req.body);
    const record = await service.runQuery(authOf(req), body, String(req.id), req.log);
    sendData(res, toQueryDto(record));
  });

  router.get('/query/:id', async (req, res) => {
    const id = idSchema.safeParse(req.params.id);
    // Malformed ids and other users' ids look the same: not found.
    const record = id.success ? await queries.findForUser(authOf(req), id.data) : null;
    if (!record) throw notFound('Query');
    sendData(res, toQueryDto(record));
  });

  router.get('/history', async (req, res) => {
    const { limit, cursor } = historySchema.parse(req.query);
    const page = await queries.listForUser(authOf(req), { limit: limit + 1, afterId: cursor });
    const items = page.slice(0, limit);
    const nextCursor = page.length > limit ? (items[items.length - 1]?.id ?? null) : null;
    sendData(res, { items: items.map(toHistoryItem), nextCursor });
  });

  return router;
}
