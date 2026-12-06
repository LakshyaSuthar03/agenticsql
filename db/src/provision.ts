// Idempotent cluster provisioning, run as the Postgres superuser before migrations.
//
// Creates (or updates) roles, databases, schema privileges and extensions. Safe to
// run on every start: on an existing volume it only fills in what is missing and
// re-applies role passwords from the environment, so password rotation and
// upgrades (e.g. the qp_ai role added in v0.2.0) need no manual steps.
//
//   qp_app         owns querypilot_app (users, history, rag schema). Never runs generated SQL.
//   qp_ai          AI service: read/write on querypilot_app.rag only (schema index).
//   qp_demo_owner  owns demo_ecommerce; migrations and seed only.
//   qp_readonly    SELECT-only on demo_ecommerce.public; runs LLM-generated SQL.
import pg from 'pg';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const adminUrl = requireEnv('ADMIN_DATABASE_URL');
const passwords = {
  qp_app: requireEnv('APP_DB_PASSWORD'),
  qp_ai: requireEnv('AI_DB_PASSWORD'),
  qp_demo_owner: requireEnv('DEMO_OWNER_PASSWORD'),
  qp_readonly: requireEnv('READONLY_DB_PASSWORD'),
};

const ROLE_OPTIONS: Record<keyof typeof passwords, string> = {
  qp_app: 'LOGIN',
  qp_ai: 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 20',
  qp_demo_owner: 'LOGIN',
  qp_readonly: 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 20',
};

function urlFor(database: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

async function withClient<T>(database: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: urlFor(database) });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

await withClient('postgres', async (c) => {
  for (const [role, password] of Object.entries(passwords) as [keyof typeof passwords, string][]) {
    const exists = await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    const verb = exists.rowCount ? 'ALTER' : 'CREATE';
    // Utility statements cannot take bind parameters; escapeLiteral handles quoting.
    await c.query(`${verb} ROLE ${role} ${ROLE_OPTIONS[role]} PASSWORD ${c.escapeLiteral(password)}`);
  }
  // Session defaults for the read-only role. The executor also sets these per
  // transaction; the role-level values are a backstop if a connection is misused.
  await c.query(`ALTER ROLE qp_readonly SET default_transaction_read_only = on`);
  await c.query(`ALTER ROLE qp_readonly SET statement_timeout = '5s'`);
  await c.query(`ALTER ROLE qp_readonly SET idle_in_transaction_session_timeout = '10s'`);
  await c.query(`ALTER ROLE qp_readonly SET search_path = public`);

  for (const [db, owner] of [
    ['querypilot_app', 'qp_app'],
    ['demo_ecommerce', 'qp_demo_owner'],
  ] as const) {
    const exists = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [db]);
    if (!exists.rowCount) await c.query(`CREATE DATABASE ${db} OWNER ${owner}`);
  }

  // By default every role may CONNECT to every database. Close that.
  await c.query('REVOKE ALL ON DATABASE postgres FROM PUBLIC');
  await c.query('REVOKE ALL ON DATABASE querypilot_app FROM PUBLIC');
  await c.query('REVOKE ALL ON DATABASE demo_ecommerce FROM PUBLIC');
  await c.query('GRANT CONNECT ON DATABASE demo_ecommerce TO qp_readonly');
  await c.query('GRANT CONNECT ON DATABASE querypilot_app TO qp_ai');
});

await withClient('demo_ecommerce', async (c) => {
  await c.query('ALTER SCHEMA public OWNER TO qp_demo_owner');
  await c.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
  await c.query('GRANT USAGE ON SCHEMA public TO qp_readonly');
  // Tables created later by qp_demo_owner in public become readable (only) by qp_readonly.
  await c.query(
    'ALTER DEFAULT PRIVILEGES FOR ROLE qp_demo_owner IN SCHEMA public GRANT SELECT ON TABLES TO qp_readonly',
  );
  // Migration bookkeeping lives outside public so qp_readonly cannot see it.
  await c.query('CREATE SCHEMA IF NOT EXISTS migrations AUTHORIZATION qp_demo_owner');
});

await withClient('querypilot_app', async (c) => {
  await c.query('ALTER SCHEMA public OWNER TO qp_app');
  await c.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
  // pgvector is not a trusted extension, so the superuser installs it here.
  await c.query('CREATE EXTENSION IF NOT EXISTS vector SCHEMA public');
  // qp_ai needs to resolve the vector type/operators in public, but gets no table
  // privileges there; its tables live in the rag schema (see app migrations).
  await c.query('GRANT USAGE ON SCHEMA public TO qp_ai');
});

console.log('[provision] roles, databases, privileges and extensions are in place');
