import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/, 'use e.g. 15m, 8h, 7d').default('8h'),
  AI_SERVICE_URL: z.url(),
  AI_SERVICE_TOKEN: z.string().min(16),
  AI_SERVICE_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DEFAULT_TENANT_SLUG: z.string().default('demo'),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
});

export type Env = z.infer<typeof schema>;

export interface Config {
  nodeEnv: Env['NODE_ENV'];
  port: number;
  databaseUrl: string;
  jwt: { secret: string; expiresIn: string };
  ai: { url: string; token: string; timeoutMs: number };
  corsOrigins: string[];
  logLevel: Env['LOG_LEVEL'];
  defaultTenantSlug: string;
  bcryptRounds: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // Report which variables are wrong without echoing their values.
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n  ${problems.join('\n  ')}`);
  }
  const e = parsed.data;
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    jwt: { secret: e.JWT_SECRET, expiresIn: e.JWT_EXPIRES_IN },
    ai: { url: e.AI_SERVICE_URL.replace(/\/$/, ''), token: e.AI_SERVICE_TOKEN, timeoutMs: e.AI_SERVICE_TIMEOUT_MS },
    corsOrigins: e.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean),
    logLevel: e.LOG_LEVEL,
    defaultTenantSlug: e.DEFAULT_TENANT_SLUG,
    bcryptRounds: e.BCRYPT_ROUNDS,
  };
}
