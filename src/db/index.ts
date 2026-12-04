import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

// Cloud databases (Supabase, Neon, etc.) require TLS. Set SQL_SSL=true in
// production; local PostgreSQL keeps the default (no SSL).
const useSsl = ['true', '1', 'require'].includes(
  (process.env.SQL_SSL || '').trim().toLowerCase()
);

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      port: Number(process.env.SQL_PORT) || 5432,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      connectionTimeoutMillis: 15000,
      // Cloud poolers silently drop idle connections. Recycling them before the
      // provider does avoids "Connection terminated unexpectedly" mid-query.
      idleTimeoutMillis: 10000,
      keepAlive: true,
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
