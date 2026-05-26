import 'dotenv/config';
import { masterPool, getClientPool } from '../config/database.js';
import { getSession } from '../sessions/sessionManager.js';
import { buildSendSchedule, sleep, randomDelayMs } from '../utils/delays.js';
import { pickTemplate, renderTemplate } from './templateRotator.js';

const DAILY_LIMIT = Number(process.env.DAILY_MESSAGE_LIMIT) || 200;
const TICK_MS = 15_000; // le scheduler vérifie la file toutes les 15s

/** Programme l'envoi d'une campagne : remplit queue_envoi avec scheduled_at étalés. */
export async function scheduleCampaign({ clientDbName, campagneId, contactIds }) {
  const pool = getClientPool(clientDbName);
  const schedule = buildSendSchedule(contactIds.length);

  const values = [];
  const params = [];
  contactIds.forEach((cid, i) => {
    const base = i * 3;
    params.push(`($${base + 1}, $${base + 2}, $${base + 3})`);
    values.push(cid, campagneId, schedule[i].toISOString());
  });

  if (values.length === 0) return { scheduled: 0 };

  await pool.query(
    `INSERT INTO queue_envoi (contact_id, campagne_id, scheduled_at)
       VALUES ${params.join(',')}`,
    values
  );
  await pool.query(`UPDATE campagnes SET statut = 'active' WHERE id = $1`, [campagneId]);
  return { scheduled: contactIds.length, firstAt: schedule[0], lastAt: schedule.at(-1) };
}

/** Combien de messages envoyés aujourd'hui (UTC server) pour ce client. */
async function sentTodayCount(pool) {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM messages_envoyes
       WHERE date_envoi::date = CURRENT_DATE`
  );
  return rows[0].n;
}

/** Traite une fournée pour un client : envoie les messages dont scheduled_at <= now. */
async function processClient(client) {
  const session = getSession(client.id);
  if (!session || session.status !== 'connected') return;

  const pool = getClientPool(client.db_name);

  const sentToday = await sentTodayCount(pool);
  if (sentToday >= DAILY_LIMIT) return;

  const { rows: due } = await pool.query(
    `SELECT q.id, q.contact_id, q.campagne_id, c.prenom, c.numero, ca.templates
       FROM queue_envoi q
       JOIN contacts c   ON c.id = q.contact_id
       JOIN campagnes ca ON ca.id = q.campagne_id
       WHERE q.statut = 'en_attente'
         AND q.scheduled_at <= NOW()
         AND ca.statut = 'active'
       ORDER BY q.scheduled_at
       LIMIT $1`,
    [DAILY_LIMIT - sentToday]
  );

  for (const item of due) {
    // Respect du delay aléatoire entre 2 envois consécutifs.
    const template = pickTemplate(item.templates, item.contact_id);
    const contenu = renderTemplate(template, { prenom: item.prenom });

    try {
      await session.sendText(item.numero, contenu);
      await pool.query(
        `INSERT INTO messages_envoyes (contact_id, campagne_id, contenu, statut)
           VALUES ($1, $2, $3, 'envoye')`,
        [item.contact_id, item.campagne_id, contenu]
      );
      await pool.query(
        `UPDATE contacts SET statut = 'envoye', date_dernier_envoi = NOW()
           WHERE id = $1 AND statut = 'nouveau'`,
        [item.contact_id]
      );
      await pool.query(`UPDATE queue_envoi SET statut = 'envoye' WHERE id = $1`, [item.id]);
      console.log(`[${client.session_id}] → ${item.numero} (${item.prenom})`);
    } catch (err) {
      console.error(`[${client.session_id}] échec ${item.numero}:`, err.message);
      await pool.query(
        `UPDATE queue_envoi
            SET statut = CASE WHEN tentatives >= 2 THEN 'echec' ELSE 'en_attente' END,
                tentatives = tentatives + 1
          WHERE id = $1`,
        [item.id]
      );
      await pool.query(
        `INSERT INTO messages_envoyes (contact_id, campagne_id, contenu, statut, erreur)
           VALUES ($1, $2, $3, 'echec', $4)`,
        [item.contact_id, item.campagne_id, contenu, err.message]
      );
    }

    await sleep(randomDelayMs());
    // Sécurité : on recompte avant chaque envoi pour ne pas dépasser la limite quotidienne.
    if ((await sentTodayCount(pool)) >= DAILY_LIMIT) break;
  }
}

/** Boucle scheduler : tourne tant que le process vit. */
export function startScheduler() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { rows: clients } = await masterPool.query(
        `SELECT id, session_id, db_name FROM clients WHERE actif = TRUE`
      );
      for (const c of clients) {
        // Pas en parallèle : on traite un client puis le suivant pour limiter la charge.
        await processClient(c);
      }
    } catch (e) {
      console.error('[scheduler] erreur:', e);
    } finally {
      running = false;
    }
  };
  setInterval(tick, TICK_MS);
  console.log(`[scheduler] démarré (tick ${TICK_MS / 1000}s, limite ${DAILY_LIMIT}/jour)`);
}
