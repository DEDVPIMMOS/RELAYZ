import { Router } from 'express';
import { masterPool } from '../config/database.js';
import { provisionClient } from '../db/createClientDb.js';
import { getOrStartSession } from '../sessions/sessionManager.js';
import { requireAdmin } from '../middleware/auth.js';

const router = Router();

router.use(requireAdmin);

router.get('/', async (_req, res) => {
  const { rows } = await masterPool.query(
    `SELECT id, nom, email, forfait, actif, date_creation FROM clients ORDER BY id DESC`
  );
  res.json(rows);
});

router.post('/', async (req, res) => {
  const { nom, email, forfait, proxy_url } = req.body || {};
  if (!nom || !email || !forfait) {
    return res.status(400).json({ error: 'nom, email, forfait requis' });
  }
  try {
    const client = await provisionClient({ nom, email, forfait, proxyUrl: proxy_url || null });
    // Démarre immédiatement la session WhatsApp (QR à scanner).
    await getOrStartSession({
      clientId: client.id,
      sessionId: client.session_id,
      dbName: client.db_name,
      proxyUrl: proxy_url || null,
    });
    res.status(201).json(client);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.patch('/:id', async (req, res) => {
  const { actif } = req.body || {};
  const { rows } = await masterPool.query(
    `UPDATE clients SET actif = COALESCE($1, actif) WHERE id = $2 RETURNING *`,
    [actif, req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: 'introuvable' });
  res.json(rows[0]);
});

export default router;
