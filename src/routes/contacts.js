import { Router } from 'express';
import { masterPool, getClientPool } from '../config/database.js';
import { parseContactBlock, importContacts } from '../services/contactImporter.js';
import { requireAdmin } from '../middleware/auth.js';

const router = Router();
router.use(requireAdmin);

async function resolveClient(req, res) {
  const { rows } = await masterPool.query(
    `SELECT id, db_name FROM clients WHERE id = $1`,
    [req.params.clientId]
  );
  if (rows.length === 0) {
    res.status(404).json({ error: 'client introuvable' });
    return null;
  }
  return rows[0];
}

router.get('/:clientId/contacts', async (req, res) => {
  const client = await resolveClient(req, res);
  if (!client) return;
  const { rows } = await getClientPool(client.db_name).query(
    `SELECT id, prenom, numero, statut, date_ajout, date_dernier_envoi
       FROM contacts ORDER BY id DESC LIMIT 1000`
  );
  res.json(rows);
});

router.post('/:clientId/contacts/import', async (req, res) => {
  const client = await resolveClient(req, res);
  if (!client) return;
  const { raw } = req.body || {};
  if (!raw) return res.status(400).json({ error: 'champ raw requis (texte copier-coller)' });

  const { contacts, errors } = parseContactBlock(raw);
  const result = await importContacts(client.db_name, contacts);
  res.json({ ...result, parse_errors: errors });
});

export default router;
