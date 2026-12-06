import pg from 'pg';

// The app pool connects as qp_app to querypilot_app only. Generated SQL is never
// run here; it goes to the AI service, which uses the read-only role.
export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString, max: 10, idleTimeoutMillis: 30_000 });
}

export type { Pool } from 'pg';
