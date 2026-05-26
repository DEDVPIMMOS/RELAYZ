import { Router } from 'express';
import { masterPool } from '../config/database.js';
import { getOrStartSession, getSession, listSessions } from '../sessions/sessionManager.js';
import { requireAdmin } from '../middleware/auth.js';

const router = Router();
router.use(requireAdmin);

router.get('/', (_req, res) => {
  res.json(listSessions());
});

/** Récupère le QR (data URL) pour qu'un client le scanne depuis le dashboard web. */
router.get('/:clientId/qr', async (req, res) => {
  const cid = Number(req.params.clientId);
  let session = getSession(cid);

  if (!session) {
    const { rows } = await masterPool.query(
      `SELECT id, session_id, db_name, proxy_url FROM clients WHERE id = $1`,
      [cid]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'client introuvable' });
    const r = rows[0];
    session = await getOrStartSession({
      clientId: r.id,
      sessionId: r.session_id,
      dbName: r.db_name,
      proxyUrl: r.proxy_url,
    });
  }

  res.json({
    status: session.status,
    qr_data_url: session.qrDataUrl,
  });
});

router.post('/:clientId/logout', async (req, res) => {
  const session = getSession(Number(req.params.clientId));
  if (!session) return res.status(404).json({ error: 'session inexistante' });
  await session.logout();
  res.json({ ok: true });
});

export default router;
