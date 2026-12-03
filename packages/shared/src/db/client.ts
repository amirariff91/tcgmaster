import { Pool, type PoolClient, type QueryResultRow } from 'pg';

const DEFAULT_POOL_MAX = 10;
const CONNECTION_TIMEOUT_MS = 15_000;
const IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 15_000;

export type PgQuery = (text: string, params?: readonly unknown[]) => Promise<unknown[]>;

function getPositiveIntEnv(name: string, fallback: number): number {
  const configured = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(configured) && configured > 0 ? configured : fallback;
}

/** A missing DATABASE_URL is a deployment configuration problem, not a DB outage. */
export class DatabaseConfigurationError extends Error {
  constructor() {
    super('DATABASE_URL is not configured; database access is unavailable');
    this.name = 'DatabaseConfigurationError';
  }
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: getPositiveIntEnv('DATABASE_POOL_MAX', DEFAULT_POOL_MAX),
  connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
  idleTimeoutMillis: IDLE_TIMEOUT_MS,
  statement_timeout: getPositiveIntEnv('DATABASE_STATEMENT_TIMEOUT_MS', DEFAULT_STATEMENT_TIMEOUT_MS),
  allowExitOnIdle: true,
});

pool.on('error', (error) => {
  console.error('Unexpected PostgreSQL pool error:', error);
});

export async function dbQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: readonly unknown[] = [],
): Promise<T[]> {
  if (!process.env.DATABASE_URL) {
    throw new DatabaseConfigurationError();
  }
  const result = await pool.query<T>(text, params as unknown[]);
  return result.rows;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  if (!process.env.DATABASE_URL) {
    throw new DatabaseConfigurationError();
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback error after original failure
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Create a PgQuery adapter bound to the shared pool (replaces legacy scraper db.ts).
 */
export function createPgQuery(): PgQuery {
  return (text, params = []) => dbQuery(text, params);
}
