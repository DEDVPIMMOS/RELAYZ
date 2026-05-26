// =============================================================================
// relayz — routes sessions WhatsApp
// =============================================================================
// Toutes admin. Pas de RLS ici : on tape `tenants` (lecture pure) via
// adminPool, ou le registre en mémoire.
// =============================================================================

import { Router } from 'express';
import { z } from 'zod';

import { adminPool } from '../config/database.js';
import {
  getOrStartSession,
  getSession,
  listSessions,
} from '../sessions/sessionManager.js';
import { requireAdmin } from '../middleware/auth.js';
import { logger } from '../utils/logger.js';

const router = Router();
router.use(requireAdmin);

const uuidParam = z.string().uuid();

// -----------------------------------------------------------------------------
// GET /api/sessions — vue globale (admin uniquement)
// -----------------------------------------------------------------------------
router.get('/', (_req, res) => {
  res.json(listSessions());
});

// -----------------------------------------------------------------------------
// GET /api/sessions/:tenantId/qr — QR data URL pour scan dashboard client
// Si la session n'est pas en mémoire (process redémarré), on la relance à
// partir des credentials persistés.
// -----------------------------------------------------------------------------
router.get('/:tenantId/qr', async (req, res, next) => {
  const parsed = uuidParam.safeParse(req.params.tenantId);
  if (!parsed.success) return res.status(400).json({ error: 'tenantId invalide' });
  const tenantId = parsed.data;

  try {
    let session = getSession(tenantId);

    if (!session) {
      const { rows } = await adminPool.query(
        `SELECT id, session_id, proxy_url, actif FROM tenants WHERE id = $1`,
        [tenantId]
      );
      if (rows.length === 0) return res.status(404).json({ error: 'tenant introuvable' });
      if (!rows[0].actif)    return res.status(403).json({ error: 'tenant inactif' });

      session = await getOrStartSession({
        tenantId:  rows[0].id,
        sessionId: rows[0].session_id,
        proxyUrl:  rows[0].proxy_url,
      });
    }

    res.json({
      status:      session.status,
      qr_data_url: session.qrDataUrl,
    });
  } catch (err) {
    next(err);
  }
});

// -----------------------------------------------------------------------------
// POST /api/sessions/:tenantId/logout — déconnecte la session Baileys
// -----------------------------------------------------------------------------
router.post('/:tenantId/logout', async (req, res, next) => {
  const parsed = uuidParam.safeParse(req.params.tenantId);
  if (!parsed.success) return res.status(400).json({ error: 'tenantId invalide' });

  try {
    const session = getSession(parsed.data);
    if (!session) return res.status(404).json({ error: 'session inexistante' });
    await session.logout();
    logger.info({ tenantId: parsed.data }, 'session déconnectée');
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
