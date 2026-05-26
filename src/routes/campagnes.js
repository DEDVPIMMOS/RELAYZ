import { Router } from 'express';
import { masterPool, getClientPool } from '../config/database.js';
import { scheduleCampaign } from '../services/messageSender.js';
import { requireAdmin } from '../middleware/auth.js';

const router = Router();
router.use(requireAdmin);

async function resolveClient(req, res) {
  const { rows } = await masterPool.query(
    `SELECT id, db_name FROM clients WHERE id = $1`,
    [req.params.clientId]
  );
  if (rows.length === 0) { res.status(404).json({ error: 'client introuvable' }); return null; }
  return rows[0];
}

router.get('/:clientId/campagnes', async (req, res) => {
  const client = await resolveClient(req, res);
  if (!client) return;
  const { rows } = await getClientPool(client.db_name).query(
    `SELECT c.*,
            (SELECT COUNT(*) FROM messages_envoyes m WHERE m.campagne_id = c.id) AS envoyes,
            (SELECT COUNT(*) FROM queue_envoi q WHERE q.campagne_id = c.id AND q.statut = 'en_attente') AS en_attente
       FROM campagnes c ORDER BY c.id DESC`
  );
  res.json(rows);
});

router.post('/:clientId/campagnes', async (req, res) => {
  const client = await resolveClient(req, res);
  if (!client) return;
  const { nom, templates } = req.body || {};
  if (!nom || !Array.isArray(templates) || templates.length === 0) {
    return res.status(400).json({ error: 'nom et templates[] requis' });
  }
  const { rows } = await getClientPool(client.db_name).query(
    `INSERT INTO campagnes (nom, templates) VALUES ($1, $2::jsonb) RETURNING *`,
    [nom, JSON.stringify(templates)]
  );
  res.status(201).json(rows[0]);
});

/** Lance la campagne sur tous les contacts au statut "nouveau" (ou liste fournie). */
router.post('/:clientId/campagnes/:campagneId/lancer', async (req, res) => {
  const client = await resolveClient(req, res);
  if (!client) return;
  const pool = getClientPool(client.db_name);
  const { contact_ids } = req.body || {};

  let ids = contact_ids;
  if (!Array.isArray(ids) || ids.length === 0) {
    const { rows } = await pool.query(
      `SELECT id FROM contacts WHERE statut = 'nouveau' ORDER BY id`
    );
    ids = rows.map((r) => r.id);
  }
  if (ids.length === 0) return res.status(400).json({ error: 'aucun contact à démarcher' });

  const out = await scheduleCampaign({
    clientDbName: client.db_name,
    campagneId: Number(req.params.campagneId),
    contactIds: ids,
  });
  res.json(out);
});

router.post('/:clientId/campagnes/:campagneId/pause', async (req, res) => {
  const client = await resolveClient(req, res);
  if (!client) return;
  await getClientPool(client.db_name).query(
    `UPDATE campagnes SET statut = 'pause' WHERE id = $1`,
    [req.params.campagneId]
  );
  res.json({ ok: true });
});

router.get('/:clientId/stats', async (req, res) => {
  const client = await resolveClient(req, res);
  if (!client) return;
  const pool = getClientPool(client.db_name);
  const [contacts, envoyes, reponses, queue] = await Promise.all([
    pool.query(`SELECT statut, COUNT(*)::int n FROM contacts GROUP BY statut`),
    pool.query(`SELECT COUNT(*)::int n FROM messages_envoyes WHERE date_envoi::date = CURRENT_DATE`),
    pool.query(`SELECT COUNT(*)::int n FROM reponses WHERE date_reception::date = CURRENT_DATE`),
    pool.query(`SELECT COUNT(*)::int n FROM queue_envoi WHERE statut = 'en_attente'`),
  ]);
  res.json({
    contacts_par_statut: contacts.rows,
    envoyes_aujourdhui: envoyes.rows[0].n,
    reponses_aujourdhui: reponses.rows[0].n,
    file_en_attente: queue.rows[0].n,
  });
});

export default router;
