/**
 * Tiny database adapter. The app speaks plain Postgres SQL; the adapter runs it on
 * - node-postgres when DATABASE_URL is set (Neon / Supabase / any Postgres), or
 * - PGlite (Postgres compiled to WASM) otherwise, so local dev and tests need no setup.
 *
 * To keep both drivers behaving identically we only use TEXT / INTEGER / DOUBLE PRECISION /
 * BOOLEAN / TIMESTAMPTZ / JSONB columns, and pass JSON as strings cast with ::jsonb.
 */
import { config } from "../config.js";
import { SCHEMA_SQL } from "./schema.js";

export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export interface Db extends Queryable {
  kind: "pg" | "pglite";
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

async function openPg(url: string): Promise<Db> {
  const pg = (await import("pg")).default;
  const needsSsl = !/localhost|127\.0\.0\.1|sslmode=disable/.test(url);
  const pool = new pg.Pool({ connectionString: url, max: 10, ssl: needsSsl ? { rejectUnauthorized: false } : undefined });
  return {
    kind: "pg",
    query: (sql, params) => pool.query(sql, params as any[]) as any,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn({ query: (sql, params) => client.query(sql, params as any[]) as any });
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    async exec(sql) {
      await pool.query(sql);
    },
    close: () => pool.end(),
  };
}

async function openPglite(dir: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  let lite: any;
  if (dir === "memory://") lite = new PGlite();
  else {
    const fs = await import("node:fs");
    fs.mkdirSync(dir, { recursive: true });
    lite = new PGlite(dir);
  }
  await lite.waitReady;
  return {
    kind: "pglite",
    query: (sql, params) => lite.query(sql, params),
    tx: (fn) => lite.transaction((t: any) => fn({ query: (sql, params) => t.query(sql, params) })),
    async exec(sql) {
      await lite.exec(sql);
    },
    close: () => lite.close(),
  };
}

let dbPromise: Promise<Db> | null = null;

/** Opens the database once, creates the schema if needed. */
export function getDb(): Promise<Db> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = config.databaseUrl ? await openPg(config.databaseUrl) : await openPglite(config.pgliteDir);
      await db.exec(SCHEMA_SQL);
      return db;
    })();
  }
  return dbPromise;
}

export async function closeDb(): Promise<void> {
  if (dbPromise) {
    const db = await dbPromise;
    dbPromise = null;
    await db.close();
  }
}

export const j = (v: unknown) => JSON.stringify(v);
