import { randomUUID } from 'node:crypto';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Config } from './config.js';
import { sendData } from './lib/http.js';
import type { Logger } from './lib/logger.js';
import { requireAuth } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import type { AiClient } from './modules/analytics/aiClient.js';
import type { DatabaseRepository, QueryRepository } from './modules/analytics/repository.js';
import { analyticsRouter } from './modules/analytics/routes.js';
import { AnalyticsService } from './modules/analytics/service.js';
import type { UserRepository } from './modules/auth/repository.js';
import { authRouter } from './modules/auth/routes.js';
import { schemaRouter } from './modules/schema/routes.js';

export interface AppDeps {
  config: Config;
  logger: Logger;
  users: UserRepository;
  queries: QueryRepository;
  databases: DatabaseRepository;
  ai: AiClient;
}

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

export function createApp(deps: AppDeps): Express {
  const { config } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback, uniquelocal');

  app.use(
    pinoHttp({
      logger: deps.logger,
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id = typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      // Log method/url/status/timing only; never bodies.
      serializers: {
        req: (req: { id: string; method: string; url: string }) => ({ id: req.id, method: req.method, url: req.url }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      autoLogging: { ignore: (req) => req.url === '/api/v1/health' },
    }),
  );
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins, exposedHeaders: ['x-request-id'] }));
  app.use(express.json({ limit: '16kb' }));

  const api = express.Router();
  api.get('/health', (_req, res) => sendData(res, { status: 'ok' }));
  api.use('/auth', authRouter(config, deps.users));
  api.use(
    '/analytics',
    requireAuth(config.jwt.secret),
    analyticsRouter(new AnalyticsService(deps.queries, deps.databases, deps.ai), deps.queries, deps.databases),
  );
  api.use('/schema', requireAuth(config.jwt.secret), schemaRouter(deps.ai, deps.databases));
  app.use('/api/v1', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
