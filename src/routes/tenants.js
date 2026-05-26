// =============================================================================
// relayz — gestion des tenants (anciennement /api/clients)
// =============================================================================
// Routes admin uniquement. Tape directement la table `tenants` via adminPool —
// c'est la SEULE table accessible sans tenantMiddleware. Les tables métier
// passent toutes par /api/tenants/:tenantId/... avec RLS.
// =============================================================================

import { Router } from 'express';
import { z } from 'zod';

import { adminPool } from '../config/database.js';
import { provisionTenant } from '../db/createClientDb.js';
import { getOrStartSession } from '../sessions/sessionManager.js';
import { requireAdmin } from '../middleware/auth.js';
import { invalidateTenantCache } from '../middleware/tenant.js';
import { validateBody } from '../utils/validate.js';
import { logger } from '../utils/logger.js';

const router = Router();
router.use(requireAdmin);

const createSchema = z.object({
  nom:       z.string().trim().min(1).max(120),
  email:     z.string().trim().toLowerCase().email().max(254),
  forfait:   z.coerce.number().int().refine((n) => n === 1 || n === 2, 'forfait doit être 1 ou 2'),
  proxy_url: z.string().trim().url().max(500).optional().nullable(),
}).strict();

const patchSchema = z.object({
  actif:     z.boolean().optional(),
  proxy_url: z.string().trim().url().max(500).nullable().optional(),
}).strict().refine((d) => Object.keys(d).length > 0, 'aucun champ à mettre à jour');

// -----------------------------------------------------------------------------
// GET /api/tenants — liste tous les tenants
// -----------------------------------------------------------------------------
router.get('/', async (_req, res, next) => {
  try {
    const { rows } = await adminPool.query(
      `SELECT id, nom, email, forfait, actif, session_id, date_creation
         FROM tenants
        ORDER BY date_creation DESC`
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// -----------------------------------------------------------------------------
// POST /api/tenants — provisionne un nouveau tenant et démarre sa session
// -----------------------------------------------------------------------------
router.post('/', validateBody(createSchema), async (req, res, next) => {
  try {
    const tenant = await provisionTenant({
      nom:       req.body.nom,
      email:     req.body.email,
      forfait:   req.body.forfait,
      proxyUrl:  req.body.proxy_url ?? null,
    });

    // Démarre immédiatement la session WhatsApp (QR à scanner via /sessions/qr).
    await getOrStartSession({
      tenantId:  tenant.id,
      sessionId: tenant.session_id,
      proxyUrl:  tenant.proxy_url,
    });

    logger.info({ tenantId: tenant.id }, 'tenant créé');
    res.status(201).json(tenant);
  } catch (err) {
    next(err);
  }
});

// -----------------------------------------------------------------------------
// PATCH /api/tenants/:tenantId — active/désactive ou met à jour le proxy
// -----------------------------------------------------------------------------
const uuidParam = z.string().uuid();

router.patch('/:tenantId', validateBody(patchSchema), async (req, res, next) => {
  const parsed = uuidParam.safeParse(req.params.tenantId);
  if (!parsed.success) return res.status(400).json({ error: 'tenantId invalide' });

  try {
    const { rows } = await adminPool.query(
      `UPDATE tenants
          SET actif     = COALESCE($1, actif),
              proxy_url = COALESCE($2, proxy_url)
        WHERE id = $3
        RETURNING id, nom, email, forfait, actif, session_id`,
      [req.body.actif ?? null, req.body.proxy_url ?? null, parsed.data]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'tenant introuvable' });

    invalidateTenantCache(parsed.data);
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

export default router;
