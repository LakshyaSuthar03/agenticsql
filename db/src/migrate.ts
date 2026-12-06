// Applies SQL migrations to both databases.
//   APP_DATABASE_URL         -> db/app/migrations   (as qp_app)
//   DEMO_OWNER_DATABASE_URL  -> db/demo/migrations  (as qp_demo_owner)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

const targets = [
  {
    label: 'app',
    databaseUrl: requireEnv('APP_DATABASE_URL'),
    dir: path.join(root, 'app', 'migrations'),
    schema: 'public',
  },
  {
    label: 'demo',
    databaseUrl: requireEnv('DEMO_OWNER_DATABASE_URL'),
    dir: path.join(root, 'demo', 'migrations'),
    // Keeps the bookkeeping table invisible to the read-only role.
    schema: 'migrations',
  },
];

for (const target of targets) {
  const applied = await runner({
    databaseUrl: target.databaseUrl,
    dir: target.dir,
    direction: 'up',
    migrationsTable: 'pgmigrations',
    migrationsSchema: target.schema,
    count: Infinity,
    singleTransaction: true,
    log: () => undefined,
  });
  console.log(
    `[migrate] ${target.label}: ${applied.length} migration(s) applied` +
      (applied.length ? ` (${applied.map((m) => m.name).join(', ')})` : ''),
  );
}
