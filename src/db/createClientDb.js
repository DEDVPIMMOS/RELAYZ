import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'dotenv/config';
import { masterPool } from '../config/database.js';

const { Client } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Provisionne un nouveau client :
 *  1. Insère la ligne dans master.clients
 *  2. Crée la base PostgreSQL dédiée warelay_client_<id>
 *  3. Applique client_schema.sql dans cette base
 *
 * @returns {Promise<{id:number, db_name:string, session_id:string}>}
 */
export async function provisionClient({ nom, email, forfait, proxyUrl = null }) {
  if (![1, 2].includes(forfait)) throw new Error('forfait doit être 1 ou 2');

  // 1. Insertion provisoire avec valeurs temporaires pour récupérer un id auto-incrémenté.
  const { rows } = await masterPool.query(
    `INSERT INTO clients (nom, email, forfait, db_name, session_id, proxy_url)
       VALUES ($1, $2, $3, 'pending', 'pending', $4)
       RETURNING id`,
    [nom, email, forfait, proxyUrl]
  );
  const id = rows[0].id;
  const dbName = `warelay_client_${id}`;
  const sessionId = `session_${id}`;

  await masterPool.query(
    `UPDATE clients SET db_name=$1, session_id=$2 WHERE id=$3`,
    [dbName, sessionId, id]
  );

  // 2. Créer la DB physique.
  const admin = new Client({
    host: process.env.PG_HOST || '127.0.0.1',
    port: Number(process.env.PG_PORT) || 5432,
    user: process.env.PG_USER,
    password: process.env.PG_PASSWORD,
    database: 'postgres',
  });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();

  // 3. Appliquer le schéma.
  const schemaSql = await fs.readFile(path.join(__dirname, 'client_schema.sql'), 'utf8');
  const clientDb = new Client({
    host: process.env.PG_HOST || '127.0.0.1',
    port: Number(process.env.PG_PORT) || 5432,
    user: process.env.PG_USER,
    password: process.env.PG_PASSWORD,
    database: dbName,
  });
  await clientDb.connect();
  await clientDb.query(schemaSql);
  await clientDb.end();

  console.log(`[provision] Client ${id} (${nom}) → DB ${dbName}, session ${sessionId}`);
  return { id, db_name: dbName, session_id: sessionId };
}

// CLI : node src/db/createClientDb.js "Nom" email@x.fr 1
if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , nom, email, forfaitRaw] = process.argv;
  if (!nom || !email || !forfaitRaw) {
    console.error('Usage: node src/db/createClientDb.js "Nom" email forfait(1|2)');
    process.exit(1);
  }
  const out = await provisionClient({ nom, email, forfait: Number(forfaitRaw) });
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}
