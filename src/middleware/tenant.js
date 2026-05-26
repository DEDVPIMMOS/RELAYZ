// =============================================================================
// relayz — middleware tenant
// =============================================================================
// Résout le tenant à partir du token / header / param d'URL, vérifie qu'il
// existe et est actif, puis expose sur la requête :
//
//   req.tenantId : UUID string
//   req.tenant   : ligne tenants (lecture seule)
//   req.db(fn)   : raccourci → withTenant(req.tenantId, fn)
//
// Toute route métier doit utiliser uniquement req.db(...) pour les requêtes
// portant sur des tables avec RLS.
// =============================================================================

import { adminPool, withTenant } from '../config/database.js';
import { logger } from '../utils/logger.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Cache court : évite un hit DB par requête sur les tenants actifs.
// TTL volontairement faible : un tenant désactivé doit cesser de fonctionner
// rapidement sans nécessiter de redémarrage.
const TTL_MS = 30_000;
const cache = new Map(); // tenantId → { tenant, expiresAt }

function getCached(tenantId) {
  const entry = cache.get(tenantId);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    cache.delete(tenantId);
    return null;
  }
  return entry.tenant;
}

function setCached(tenantId, tenant) {
  cache.set(tenantId, { tenant, expiresAt: Date.now() + TTL_MS });
}

export function invalidateTenantCache(tenantId) {
  if (tenantId) cache.delete(tenantId);
  else cache.clear();
}

/**
 * Résolution du tenantId pour la requête courante.
 *
 * Ordre de priorité :
 *   1. req.params.tenantId   (routes /api/:tenantId/...)
 *   2. header x-tenant-id    (clients API)
 *
 * Renvoie null si aucun ID trouvé ou format invalide — le middleware
 * répondra 400.
 */
function resolveTenantId(req) {
  const candidate = req.params?.tenantId || req.get('x-tenant-id') || null;
  if (!candidate || !UUID_RE.test(candidate)) return null;
  return candidate.toLowerCase();
}

export async function tenantMiddleware(req, res, next) {
  const tenantId = resolveTenantId(req);
  if (!tenantId) {
    return res.status(400).json({ error: 'tenant_id manquant ou invalide' });
  }

  try {
    let tenant = getCached(tenantId);
    if (!tenant) {
      const { rows } = await adminPool.query(
        'SELECT id, nom, forfait, session_id, actif FROM tenants WHERE id = $1',
        [tenantId]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: 'tenant introuvable' });
      }
      tenant = rows[0];
      setCached(tenantId, tenant);
    }

    if (!tenant.actif) {
      return res.status(403).json({ error: 'tenant inactif' });
    }

    req.tenantId = tenantId;
    req.tenant   = tenant;
    // Raccourci : toute requête métier passe par ici.
    req.db = (fn) => withTenant(tenantId, fn);

    return next();
  } catch (err) {
    logger.error({ err: err.message, tenantId }, 'tenantMiddleware erreur');
    return res.status(500).json({ error: 'résolution tenant impossible' });
  }
}
