// =============================================================================
// relayz — routes campagnes (RLS)
// =============================================================================

import { Router } from 'express';
import { z } from 'zod';

import { requireAdmin } from '../middleware/auth.js';
import { tenantMiddleware } from '../middleware/tenant.js';
import { validateBody } from '../utils/validate.js';
import { scheduleCampaign } from '../services/messageSender.js';

const router = Router({ mergeParams: true });
router.use(requireAdmin);
router.use(tenantMiddleware);

const createSchema = z.object({
  nom:       z.string().trim().min(1).max(200),
  // Templates : au moins 1, max 20, chacun ≤ 4 Kio. Limite anti-DoS et anti-spam.
  templates: z.array(z.string().min(1).max(4_000)).min(1).max(20),
}).strict();

const lancerSchema = z.object({
  contact_ids: z.array(z.coerce.number().int().positive()).max(10_000).optional(),
}).strict();

const idParam = z.coerce.number().int().positive();

// -----------------------------------------------------------------------------
// GET /api/tenants/:tenantId/campagnes
// -----------------------------------------------------------------------------
router.get('/', async (req, res, next) => {
  try {
    const rows = await req.db(async (client) => {
      const { rows } = await client.query(
        `SELECT c.*,
                (SELECT COUNT(*) FROM messages_envoyes m
                  WHERE m.campagne_id = c.id) AS envoyes,
                (SELECT COUNT(*) FROM queue_envoi q
                  WHERE q.campagne_id = c.id AND q.statut = 'en_attente') AS en_attente
           FROM campagnes c
          ORDER BY c.id DESC`
      );
      return rows;
    });
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// -----------------------------------------------------------------------------
// POST /api/tenants/:tenantId/campagnes
// -----------------------------------------------------------------------------
router.post('/', validateBody(createSchema), async (req, res, next) => {
  try {
    const row = await req.db(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO campagnes (tenant_id, nom, templates)
           VALUES (current_setting('app.current_tenant')::uuid, $1, $2::jsonb)
         RETURNING *`,
        [req.body.nom, JSON.stringify(req.body.templates)]
      );
      return rows[0];
    });
    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
});

// -----------------------------------------------------------------------------
// POST /api/tenants/:tenantId/campagnes/:campagneId/lancer
// -----------------------------------------------------------------------------
router.post('/:campagneId/lancer', validateBody(lancerSchema), async (req, res, next) => {
  const campagneIdParsed = idParam.safeParse(req.params.campagneId);
  if (!campagneIdParsed.success) return res.status(400).json({ error: 'campagneId invalide' });
  const campagneId = campagneIdParsed.data;

  try {
    // Résolution des contact_ids dans la même transaction tenant : soit ceux
    // fournis (filtrés pour appartenance via RLS), soit tous les contacts au
    // statut "nouveau".
    const ids = await req.db(async (client) => {
      if (Array.isArray(req.body.contact_ids) && req.body.contact_ids.length > 0) {
        // RLS filtre automatiquement : un id qui n'appartient pas au tenant
        // disparaît du résultat.
        const { rows } = await client.query(
          `SELECT id FROM contacts WHERE id = ANY($1::bigint[])`,
          [req.body.contact_ids]
        );
        return rows.map((r) => r.id);
      }
      const { rows } = await client.query(
        `SELECT id FROM contacts WHERE statut = 'nouveau' ORDER BY id`
      );
      return rows.map((r) => r.id);
    });

    if (ids.length === 0) return res.status(400).json({ error: 'aucun contact à démarcher' });

    const out = await scheduleCampaign({
      tenantId:   req.tenantId,
      campagneId,
      contactIds: ids,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

// -----------------------------------------------------------------------------
// POST /api/tenants/:tenantId/campagnes/:campagneId/pause
// -----------------------------------------------------------------------------
router.post('/:campagneId/pause', async (req, res, next) => {
  const campagneIdParsed = idParam.safeParse(req.params.campagneId);
  if (!campagneIdParsed.success) return res.status(400).json({ error: 'campagneId invalide' });

  try {
    const updated = await req.db(async (client) => {
      const { rowCount } = await client.query(
        `UPDATE campagnes SET statut = 'pause' WHERE id = $1`,
        [campagneIdParsed.data]
      );
      return rowCount;
    });
    if (updated === 0) return res.status(404).json({ error: 'campagne introuvable' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// -----------------------------------------------------------------------------
// GET /api/tenants/:tenantId/stats
// -----------------------------------------------------------------------------
router.get('/stats', async (req, res, next) => {
  try {
    const stats = await req.db(async (client) => {
      const [contacts, envoyes, reponses, queue] = await Promise.all([
        client.query(`SELECT statut, COUNT(*)::int n FROM contacts GROUP BY statut`),
        client.query(
          `SELECT COUNT(*)::int n FROM messages_envoyes
            WHERE date_envoi::date = CURRENT_DATE`
        ),
        client.query(
          `SELECT COUNT(*)::int n FROM reponses
            WHERE date_reception::date = CURRENT_DATE`
        ),
        client.query(
          `SELECT COUNT(*)::int n FROM queue_envoi
            WHERE statut = 'en_attente'`
        ),
      ]);
      return {
        contacts_par_statut:  contacts.rows,
        envoyes_aujourdhui:   envoyes.rows[0].n,
        reponses_aujourdhui:  reponses.rows[0].n,
        file_en_attente:      queue.rows[0].n,
      };
    });
    res.json(stats);
  } catch (err) {
    next(err);
  }
});

export default router;
