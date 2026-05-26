// =============================================================================
// relayz — accès PostgreSQL avec Row Level Security
// =============================================================================
// Une seule base `relayz`. L'isolation cross-tenant est imposée par RLS côté
// serveur. Côté Node, l'unique porte d'entrée est `withTenant()` qui ouvre
// une transaction et positionne `app.current_tenant` en mode local (reset
// automatique au COMMIT/ROLLBACK — pas de fuite sur le pool).
// =============================================================================

import pg from 'pg';
import 'dotenv/config';

const { Pool } = pg;

// -----------------------------------------------------------------------------
// Pool applicatif : rôle relayz_app (NOBYPASSRLS).
// C'est le SEUL pool utilisé pour les données tenant.
// -----------------------------------------------------------------------------
export const pool = new Pool({
  host:               process.env.PG_HOST     || '127.0.0.1',
  port:               Number(process.env.PG_PORT) || 5432,
  database:           process.env.PG_DATABASE || 'relayz',
  user:               process.env.PG_APP_USER || 'relayz_app',
  password:           process.env.PG_APP_PASSWORD,
  max:                Number(process.env.PG_POOL_MAX) || 10,
  idleTimeoutMillis:  30_000,
  // Garde-fou : refuse toute requête qui resterait pendue plus que ce délai.
  statement_timeout:  Number(process.env.PG_STATEMENT_TIMEOUT_MS) || 15_000,
});

// -----------------------------------------------------------------------------
// Pool admin : utilisé uniquement pour la table `tenants` (création de tenant,
// listing global). Tourne sous le rôle propriétaire qui n'a PAS accès aux
// tables métier en runtime — protection en profondeur.
// -----------------------------------------------------------------------------
export const adminPool = new Pool({
  host:               process.env.PG_HOST     || '127.0.0.1',
  port:               Number(process.env.PG_PORT) || 5432,
  database:           process.env.PG_DATABASE || 'relayz',
  user:               process.env.PG_ADMIN_USER || 'relayz_owner',
  password:           process.env.PG_ADMIN_PASSWORD,
  max:                3,
  idleTimeoutMillis:  30_000,
  statement_timeout:  10_000,
});

// -----------------------------------------------------------------------------
// withTenant — wrapper transactionnel obligatoire pour tout accès tenant.
//
// Garanties :
//   1. Ouvre une transaction.
//   2. set_config('app.current_tenant', $1, true)  → portée locale à la
//      transaction. Reset garanti par PostgreSQL au COMMIT ou au ROLLBACK,
//      même en cas d'exception : impossible de fuiter sur le pool.
//   3. Le rôle relayz_app étant NOBYPASSRLS, toute requête sur une table
//      protégée filtrera automatiquement par tenant_id.
//
// Usage :
//   await withTenant(tenantId, async (client) => {
//     const { rows } = await client.query('SELECT * FROM contacts');
//     return rows;
//   });
//
// Le callback reçoit un `client` PG dédié (PoolClient) et doit utiliser
// uniquement ce client — pas le pool — pour que tout reste dans la
// transaction où app.current_tenant est positionné.
// -----------------------------------------------------------------------------
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function withTenant(tenantId, fn) {
  if (typeof tenantId !== 'string' || !UUID_RE.test(tenantId)) {
    // Refuse tout ce qui n'est pas un UUID strict — barrière contre une
    // injection via set_config (paramètre lié, donc déjà sûr, mais on fail
    // plus tôt et plus clairement).
    throw new Error('withTenant: tenantId doit être un UUID valide');
  }
  if (typeof fn !== 'function') {
    throw new Error('withTenant: callback manquant');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // 3e argument à true → is_local : la valeur ne survit pas à la transaction.
    await client.query(
      "SELECT set_config('app.current_tenant', $1, true)",
      [tenantId]
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* connexion déjà perdue */ }
    throw err;
  } finally {
    client.release();
  }
}

// -----------------------------------------------------------------------------
// Fermeture propre (utilisée par les scripts de migration et les tests).
// -----------------------------------------------------------------------------
export async function closeAllPools() {
  await Promise.allSettled([pool.end(), adminPool.end()]);
}
