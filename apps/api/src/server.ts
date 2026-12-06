import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { createLogger } from './lib/logger.js';
import { HttpAiClient } from './modules/analytics/aiClient.js';
import { PgDatabaseRepository, PgQueryRepository } from './modules/analytics/repository.js';
import { PgUserRepository } from './modules/auth/repository.js';

const config = loadConfig();
const logger = createLogger(config.logLevel);
const pool = createPool(config.databaseUrl);
pool.on('error', (err) => logger.error({ err }, 'idle database client error'));

const app = createApp({
  config,
  logger,
  users: new PgUserRepository(pool),
  queries: new PgQueryRepository(pool),
  databases: new PgDatabaseRepository(pool),
  ai: new HttpAiClient(config.ai.url, config.ai.token, config.ai.timeoutMs),
});

const server = app.listen(config.port, () => {
  logger.info({ port: config.port }, 'api listening');
});

const shutdown = (signal: string) => {
  logger.info({ signal }, 'shutting down');
  server.close(() => {
    void pool.end().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
