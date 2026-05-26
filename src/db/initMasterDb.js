import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'dotenv/config';

const { Client } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PG_MASTER_DB = process.env.PG_MASTER_DB || 'warelay_master';

async function ensureDatabase() {
  const admin = new Client({
    host: process.env.PG_HOST || '127.0.0.1',
    port: Number(process.env.PG_PORT) || 5432,
    user: process.env.PG_USER,
    password: process.env.PG_PASSWORD,
    database: 'postgres',
  });
  await admin.connect();
  const { rows } = await admin.query(
    'SELECT 1 FROM pg_database WHERE datname = $1',
    [PG_MASTER_DB]
  );
  if (rows.length === 0) {
    await admin.query(`CREATE DATABASE "${PG_MASTER_DB}"`);
    console.log(`[master] DB créée : ${PG_MASTER_DB}`);
  } else {
    console.log(`[master] DB déjà présente : ${PG_MASTER_DB}`);
  }
  await admin.end();
}

async function applySchema() {
  const sql = await fs.readFile(path.join(__dirname, 'master_schema.sql'), 'utf8');
  const client = new Client({
    host: process.env.PG_HOST || '127.0.0.1',
    port: Number(process.env.PG_PORT) || 5432,
    user: process.env.PG_USER,
    password: process.env.PG_PASSWORD,
    database: PG_MASTER_DB,
  });
  await client.connect();
  await client.query(sql);
  await client.end();
  console.log('[master] Schéma appliqué.');
}

await ensureDatabase();
await applySchema();
