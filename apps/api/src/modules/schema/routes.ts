import { Router, type Request } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { sendData } from '../../lib/http.js';
import { authOf } from '../../middleware/auth.js';
import { AiServiceError, type AiClient, type AiSchemaVersion, type AiScope } from '../analytics/aiClient.js';
import type { DatabaseRepository } from '../analytics/repository.js';

const databaseId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'Invalid database id');
const getSchema = z.object({ databaseId });
const syncSchema = z.object({ databaseId, force: z.boolean().default(false) });

const toVersion = (v: AiSchemaVersion) => ({
  versionId: v.version_id,
  version: v.version,
  status: v.status,
  fingerprint: v.fingerprint,
  embeddingModel: v.embedding_model,
  documentCount: v.document_count,
  createdAt: v.created_at,
  activatedAt: v.activated_at,
  syncTrigger: v.sync_trigger,
});

const unavailable = (error: unknown) => {
  if (error instanceof AiServiceError) {
    return new AppError(503, 'AI_SERVICE_UNAVAILABLE', 'The AI service is unavailable. Please try again shortly.');
  }
  return error;
};

export function schemaRouter(ai: AiClient, databases: DatabaseRepository): Router {
  const router = Router();

  // Tenant comes from the token; the database must be registered for that tenant.
  async function scopeFor(req: Request, id: string): Promise<AiScope> {
    const auth = authOf(req);
    const database = await databases.findForTenant(auth.tenantId, id);
    if (!database) throw new AppError(404, 'DATABASE_NOT_FOUND', 'Database not found');
    return { requestId: String(req.id), tenantId: auth.tenantId, databaseId: database.id };
  }

  router.get('/', async (req, res) => {
    const { databaseId: id } = getSchema.parse(req.query);
    const scope = await scopeFor(req, id);
    const info = await ai.getSchema(scope).catch((e: unknown) => {
      throw unavailable(e);
    });
    if (!info) {
      throw new AppError(
        404,
        'SCHEMA_NOT_INDEXED',
        'This database has not been indexed yet. Run a schema sync or ask a question to build the index.',
      );
    }
    sendData(res, {
      databaseId: scope.databaseId,
      active: toVersion(info.active),
      tables: info.tables.map((t) => ({
        name: t.name,
        description: t.description,
        columns: t.columns.map((c) => ({
          name: c.name,
          dataType: c.data_type,
          nullable: c.nullable,
          description: c.description,
          isPrimaryKey: c.is_primary_key,
          references: c.references,
          allowedValues: c.allowed_values,
        })),
      })),
      relationships: info.relationships,
      glossaryTerms: info.glossary_terms,
      glossaryWarnings: info.glossary_warnings,
      versions: info.versions.map(toVersion),
    });
  });

  router.post('/sync', async (req, res) => {
    const body = syncSchema.parse(req.body);
    const scope = await scopeFor(req, body.databaseId);
    const result = await ai.syncSchema(scope, body.force).catch((e: unknown) => {
      throw unavailable(e);
    });
    if (result.status === 'failed' || !result.version) {
      req.log.warn({ errorCode: result.error?.code }, 'schema sync failed');
      throw new AppError(502, 'SCHEMA_SYNC_FAILED', result.error?.message ?? 'Schema synchronization failed', {
        reason: result.error?.code,
      });
    }
    req.log.info({ status: result.status, version: result.version.version, durationMs: result.duration_ms }, 'schema sync');
    sendData(res, {
      databaseId: scope.databaseId,
      status: result.status,
      version: toVersion(result.version),
      durationMs: result.duration_ms,
    });
  });

  return router;
}
