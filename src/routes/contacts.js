// =============================================================================
// relayz — routes contacts (RLS)
// =============================================================================
// Toutes les requêtes passent par req.db() → withTenant() → RLS PostgreSQL.
// Aucun appel direct à pool.query() sur les tables tenant.
// =============================================================================

import { Router } from 'express';
import { z } from 'zod';

import { requireAdmin } from '../middleware/auth.js';
import { tenantMiddleware } from '../middleware/tenant.js';
import { validateBody } from '../utils/validate.js';
import { parseContactBlock, importContacts } from '../services/contactImporter.js';

// mergeParams: true → on récupère :tenantId hérité du parent (index.js).
const router = Router({ mergeParams: true });
router.use(requireAdmin);
router.use(tenantMiddleware);

const importSchema = z.object({
  raw: z.string().min(1).max(1_000_000), // ~1 Mio de texte brut max
}).strict();

// -----------------------------------------------------------------------------
// GET /api/tenants/:tenantId/contacts
// -----------------------------------------------------------------------------
router.get('/', async (req, res, next) => {
  try {
    const rows = await req.db(async (client) => {
      const { rows } = await client.query(
        `SELECT id, prenom, numero, statut, date_ajout, date_dernier_envoi
           FROM contacts
          ORDER BY id DESC
          LIMIT 1000`
      );
      return rows;
    });
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// -----------------------------------------------------------------------------
// POST /api/tenants/:tenantId/contacts/import — import bulk depuis texte brut
// -----------------------------------------------------------------------------
router.post('/import', validateBody(importSchema), async (req, res, next) => {
  try {
    const { contacts, errors } = parseContactBlock(req.body.raw);
    const result = await importContacts(req.tenantId, contacts);
    res.json({ ...result, parse_errors: errors });
  } catch (err) {
    next(err);
  }
});

export default router;
