import pg from 'pg';
import 'dotenv/config';

const { Pool } = pg;

const baseConfig = {
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  user: process.env.PG_USER,
  password: process.env.PG_PASSWORD,
  max: 5,
  idleTimeoutMillis: 30_000,
};

export const masterPool = new Pool({
  ...baseConfig,
  database: process.env.PG_MASTER_DB || 'warelay_master',
});

const clientPools = new Map();

export function getClientPool(dbName) {
  if (!clientPools.has(dbName)) {
    clientPools.set(dbName, new Pool({ ...baseConfig, database: dbName }));
  }
  return clientPools.get(dbName);
}

export async function closeAllPools() {
  await masterPool.end();
  for (const p of clientPools.values()) await p.end();
  clientPools.clear();
}
