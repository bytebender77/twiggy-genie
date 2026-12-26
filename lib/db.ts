import { readFileSync } from 'node:fs';
import path from 'node:path';
import { seed } from './seed';

/** The small slice of Postgres we use. Implemented by `pg` in production and PGlite locally. */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Runs `fn` in a transaction; any throw rolls everything back. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
}

export async function connectPostgres(connectionString: string): Promise<Db> {
  const { Pool } = await import('pg');
  // Hosted Postgres URLs say sslmode=require. pg already checks the certificate for it; naming that mode avoids its warning.
  const url = connectionString.replace('sslmode=require', 'sslmode=verify-full');
  const pool = new Pool({ connectionString: url, max: 5, idleTimeoutMillis: 10_000 });
  pool.on('error', (err) => console.error('idle postgres client error', err.message));
  return {
    query: async (sql, params) => (await pool.query(sql, params)).rows,
    exec: async (sql) => void (await pool.query(sql)),
    async tx(fn) {
      const client = await pool.connect();
      const inner: Db = {
        query: async (sql, params) => (await client.query(sql, params)).rows,
        exec: async (sql) => void (await client.query(sql)),
        tx: (nested) => nested(inner),
      };
      try {
        await client.query('begin');
        const result = await fn(inner);
        await client.query('commit');
        return result;
      } catch (err) {
        await client.query('rollback');
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

/** Embedded Postgres (WASM): same SQL, no server to install. `dir` undefined = in memory. */
export async function connectPglite(dir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite(dir);
  type Queryable = Pick<typeof lite, 'query' | 'exec'>;
  const wrap = (q: Queryable): Db => ({
    query: async <T>(sql: string, params?: unknown[]) => (await q.query<T>(sql, params)).rows,
    exec: async (sql) => void (await q.exec(sql)),
    tx: (nested) => nested(wrap(q)),
  });
  return { ...wrap(lite), tx: (fn) => lite.transaction((t) => fn(wrap(t as unknown as Queryable))) as never };
}

export async function setupSchema(db: Db): Promise<void> {
  await db.exec(readFileSync(path.join(process.cwd(), 'db/schema.sql'), 'utf8'));
  await seed(db);
}

async function open(): Promise<Db> {
  if (process.env.DATABASE_URL) return connectPostgres(process.env.DATABASE_URL);
  if (process.env.VERCEL) throw new Error('DATABASE_URL is not set');
  const db = await connectPglite(process.env.PGLITE_DIR ?? '.pglite');
  await setupSchema(db);
  return db;
}

// Kept on globalThis so dev hot reloads reuse one connection.
const store = globalThis as unknown as { __twiggyDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  store.__twiggyDb ??= open().catch((err) => {
    store.__twiggyDb = undefined; // let the next request retry
    throw err;
  });
  return store.__twiggyDb;
}

export function setDb(db: Db): void {
  store.__twiggyDb = Promise.resolve(db);
}
