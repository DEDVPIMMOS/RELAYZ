// =============================================================================
// relayz — scheduler d'envoi WhatsApp
// =============================================================================
// Tourne en boucle (setInterval) : pour chaque tenant actif, consomme
// queue_envoi dans les limites quotidiennes. Tout accès aux tables métier
// passe par withTenant() — RLS impose l'isolation côté SQL.
// =============================================================================

import 'dotenv/config';

import { adminPool, withTenant } from '../config/database.js';
import { getSession } from '../sessions/sessionManager.js';
import { buildSendSchedule, sleep, randomDelayMs, isWithinSendWindow } from '../utils/delays.js';
import { pickTemplate, renderTemplate } from './templateRotator.js';
import { logger } from '../utils/logger.js';

const DAILY_LIMIT = Number(process.env.DAILY_MESSAGE_LIMIT) || 200;
const TICK_MS     = Number(process.env.SCHEDULER_TICK_MS)   || 15_000;

// -----------------------------------------------------------------------------
// scheduleCampaign — remplit queue_envoi pour une campagne donnée.
// -----------------------------------------------------------------------------
export async function scheduleCampaign({ tenantId, campagneId, contactIds }) {
  if (!Array.isArray(contactIds) || contactIds.length === 0) {
    return { scheduled: 0 };
  }
  const schedule = buildSendSchedule(contactIds.length);

  return withTenant(tenantId, async (client) => {
    // Tuples ($1, $2, $3, $4) × N : (tenant_id, contact_id, campagne_id, scheduled_at).
    // tenant_id est lu côté SQL via current_setting — RLS le validera.
    const params = [];
    const tuples = [];
    contactIds.forEach((cid, i) => {
      const base = i * 3;
      tuples.push(
        `(current_setting('app.current_tenant')::uuid, $${base + 1}, $${base + 2}, $${base + 3})`
      );
      params.push(cid, campagneId, schedule[i].toISOString());
    });

    await client.query(
      `INSERT INTO queue_envoi (tenant_id, contact_id, campagne_id, scheduled_at)
         VALUES ${tuples.join(',')}`,
      params
    );
    await client.query(
      `UPDATE campagnes SET statut = 'active' WHERE id = $1`,
      [campagneId]
    );

    return {
      scheduled: contactIds.length,
      firstAt:   schedule[0],
      lastAt:    schedule.at(-1),
    };
  });
}

// -----------------------------------------------------------------------------
// Compteur quotidien — utilisé pour respecter DAILY_LIMIT.
// -----------------------------------------------------------------------------
async function sentTodayCount(client) {
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS n
       FROM messages_envoyes
      WHERE date_envoi::date = CURRENT_DATE`
  );
  return rows[0].n;
}

// -----------------------------------------------------------------------------
// processTenant — traite une fournée d'envois pour un tenant donné.
//
// Choix d'implémentation : on ouvre UNE transaction par message envoyé
// plutôt qu'une grosse transaction qui couvrirait toute la boucle. Raisons :
//   - les sleep aléatoires inter-envois feraient durer la transaction
//     plusieurs minutes, retenant des verrous.
//   - en cas de plantage Baileys au milieu, on garde les envois déjà
//     confirmés en base.
// -----------------------------------------------------------------------------
async function processTenant(tenant) {
  const session = getSession(tenant.id);
  if (!session || session.status !== 'connected') return;

  // Garde-fou anti-ban : aucun envoi hors de la fenêtre autorisée, même pour
  // les messages en retard (rattrapage / retries devenus "dus" la nuit).
  if (!isWithinSendWindow()) return;

  // 1. Décompte du jour + récupération de la fournée à traiter (1 transaction).
  const due = await withTenant(tenant.id, async (client) => {
    const sentToday = await sentTodayCount(client);
    if (sentToday >= DAILY_LIMIT) return [];

    const { rows } = await client.query(
      `SELECT q.id, q.contact_id, q.campagne_id,
              c.prenom, c.numero, ca.templates
         FROM queue_envoi q
         JOIN contacts  c  ON c.id  = q.contact_id
         JOIN campagnes ca ON ca.id = q.campagne_id
        WHERE q.statut = 'en_attente'
          AND q.scheduled_at <= NOW()
          AND ca.statut = 'active'
        ORDER BY q.scheduled_at
        LIMIT $1`,
      [DAILY_LIMIT - sentToday]
    );
    return rows;
  });

  // 2. Boucle d'envoi : 1 transaction par message.
  for (const item of due) {
    const template = pickTemplate(item.templates, item.contact_id);
    const contenu  = renderTemplate(template, { prenom: item.prenom });

    try {
      await session.sendText(item.numero, contenu);

      await withTenant(tenant.id, async (client) => {
        await client.query(
          `INSERT INTO messages_envoyes
             (tenant_id, contact_id, campagne_id, contenu, statut)
           VALUES (current_setting('app.current_tenant')::uuid, $1, $2, $3, 'envoye')`,
          [item.contact_id, item.campagne_id, contenu]
        );
        await client.query(
          `UPDATE contacts
              SET statut = 'envoye', date_dernier_envoi = NOW()
            WHERE id = $1 AND statut = 'nouveau'`,
          [item.contact_id]
        );
        await client.query(
          `UPDATE queue_envoi SET statut = 'envoye' WHERE id = $1`,
          [item.id]
        );
      });

      logger.info(
        { sessionId: tenant.session_id, contactId: item.contact_id },
        'message envoyé'
      );
    } catch (err) {
      logger.error(
        { sessionId: tenant.session_id, err: err.message, contactId: item.contact_id },
        'échec envoi'
      );
      await withTenant(tenant.id, async (client) => {
        await client.query(
          `UPDATE queue_envoi
              SET statut     = CASE WHEN tentatives >= 2 THEN 'echec' ELSE 'en_attente' END,
                  tentatives = tentatives + 1
            WHERE id = $1`,
          [item.id]
        );
        await client.query(
          `INSERT INTO messages_envoyes
             (tenant_id, contact_id, campagne_id, contenu, statut, erreur)
           VALUES (current_setting('app.current_tenant')::uuid, $1, $2, $3, 'echec', $4)`,
          [item.contact_id, item.campagne_id, contenu, err.message]
        );
      });
    }

    // Délai aléatoire anti-pattern entre 2 envois.
    await sleep(randomDelayMs());

    // La fenêtre a pu se fermer pendant le sleep (fournée longue arrivant
    // jusqu'à 13h) → on stoppe, le reste repartira à la prochaine fenêtre.
    if (!isWithinSendWindow()) break;

    // Recheck limite quotidienne — on coupe net si dépassée pendant la fournée.
    const stillBelow = await withTenant(tenant.id, async (client) =>
      (await sentTodayCount(client)) < DAILY_LIMIT
    );
    if (!stillBelow) break;
  }
}

// -----------------------------------------------------------------------------
// startScheduler — boucle qui tourne tant que le process vit.
// -----------------------------------------------------------------------------
export function startScheduler() {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      // Liste des tenants actifs lue via adminPool (table de référence).
      const { rows: tenants } = await adminPool.query(
        `SELECT id, session_id FROM tenants WHERE actif = TRUE`
      );
      // Concurrent : chaque compte WhatsApp est indépendant (son propre rythme
      // 60-90s). En séquentiel, un tenant avec une grosse fournée bloquait tous
      // les autres pendant des heures. allSettled isole les échecs par tenant.
      // (Pendant ses sleep, processTenant ne retient aucune connexion du pool.)
      await Promise.allSettled(tenants.map((t) => processTenant(t)));
    } catch (err) {
      logger.error({ err: err.message }, 'scheduler erreur tick');
    } finally {
      running = false;
    }
  };

  setInterval(tick, TICK_MS);
  logger.info(
    { tickMs: TICK_MS, dailyLimit: DAILY_LIMIT },
    'scheduler démarré'
  );
}
