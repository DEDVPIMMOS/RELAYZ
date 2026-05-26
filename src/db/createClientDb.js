// =============================================================================
// relayz — provisioning d'un tenant
// =============================================================================
// Plus de CREATE DATABASE par client (modèle mai 2026 : mono-DB + RLS).
// Ce script se contente d'insérer une ligne dans la table `tenants`. Le
// session_id est dérivé de l'UUID pour rester unique et opaque.
// =============================================================================

import { adminPool } from '../config/database.js';
import { logger } from '../utils/logger.js';

/**
 * Provisionne un nouveau tenant.
 *
 * @param {{nom:string, email:string, forfait:1|2, proxyUrl?:string|null}} args
 * @returns {Promise<{
 *   id:string, nom:string, email:string, forfait:number,
 *   session_id:string, proxy_url:string|null, actif:boolean,
 * }>}
 */
export async function provisionTenant({ nom, email, forfait, proxyUrl = null }) {
  if (![1, 2].includes(forfait)) {
    throw new Error('forfait doit être 1 ou 2');
  }

  // Génération atomique : Postgres assigne l'UUID via gen_random_uuid(),
  // et on dérive session_id directement de cet UUID (8 premiers caractères
  // hex suffisent pour l'unicité — collision = unique violation côté DB).
  const { rows } = await adminPool.query(
    `INSERT INTO tenants (nom, email, forfait, session_id, proxy_url)
       VALUES (
         $1, $2, $3,
         'session_' || REPLACE(gen_random_uuid()::text, '-', ''),
         $4
       )
     RETURNING id, nom, email, forfait, session_id, proxy_url, actif`,
    [nom, email, forfait, proxyUrl]
  );

  const tenant = rows[0];
  logger.info({ tenantId: tenant.id }, 'tenant provisionné');
  return tenant;
}

// -----------------------------------------------------------------------------
// CLI : node src/db/createClientDb.js "Nom" email@x.fr 1
// -----------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , nom, email, forfaitRaw, proxyUrl = null] = process.argv;
  if (!nom || !email || !forfaitRaw) {
    console.error('Usage: node src/db/createClientDb.js "Nom" email forfait(1|2) [proxy_url]');
    process.exit(1);
  }
  try {
    const out = await provisionTenant({
      nom,
      email,
      forfait: Number(forfaitRaw),
      proxyUrl: proxyUrl || null,
    });
    console.log(JSON.stringify(out, null, 2));
    process.exit(0);
  } catch (err) {
    console.error('[provision] erreur:', err.message);
    process.exit(1);
  }
}
