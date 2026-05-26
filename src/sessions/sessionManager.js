// =============================================================================
// relayz — gestionnaire de sessions Baileys (mai 2026)
// =============================================================================
// Une instance par tenant. Logger Baileys en mode `silent` : aucun contenu
// WhatsApp ne quitte la mémoire vers un fichier. Le QR n'est jamais imprimé
// au terminal — il transite uniquement en data URL vers le navigateur du
// client final via HTTPS+Tailscale.
// =============================================================================

import path from 'node:path';
import fs from 'node:fs/promises';
import {
  default as makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import QRCode from 'qrcode';
import P from 'pino';
import { SocksProxyAgent } from 'socks-proxy-agent';
import 'dotenv/config';

import { adminPool, withTenant } from '../config/database.js';
import { logger } from '../utils/logger.js';

const SESSIONS_DIR = process.env.SESSIONS_DIR || './sessions_data';

// Logger Baileys dédié — niveau silent, AUCUN log de contenu WhatsApp.
// Doit rester silent en production. Toute exception est remontée via les
// events `connection.update` et tracée par Winston côté relayz (sans contenu).
const baileysLogger = P({ level: 'silent' });

/**
 * Une instance par tenant WhatsApp. Isolée : un crash/ban d'une session
 * n'affecte aucune autre.
 */
class WhatsAppSession {
  constructor({ tenantId, sessionId, proxyUrl }) {
    this.tenantId  = tenantId;
    this.sessionId = sessionId;
    this.proxyUrl  = proxyUrl;
    this.sock      = null;
    this.qrDataUrl = null;   // base64 PNG servi à l'UI web
    this.status    = 'idle'; // idle | connecting | qr | connected | closed
  }

  async start() {
    this.status = 'connecting';
    const authDir = path.join(SESSIONS_DIR, this.sessionId);
    await fs.mkdir(authDir, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    const { version } = await fetchLatestBaileysVersion();
    const agent = this.proxyUrl ? new SocksProxyAgent(this.proxyUrl) : undefined;

    this.sock = makeWASocket({
      version,
      auth: state,
      // Logger silent : Baileys n'écrit rien — ni JID, ni contenu, ni clés.
      logger: baileysLogger,
      // QR servi via l'UI HTTPS uniquement, jamais sur stdout.
      printQRInTerminal: false,
      browser: ['Relayz', 'Chrome', '1.0'],
      agent,
      fetchAgent: agent,
    });

    this.sock.ev.on('creds.update', saveCreds);
    this.sock.ev.on('connection.update', (u) => this.onConnectionUpdate(u));
    this.sock.ev.on('messages.upsert', (m) => this.onIncomingMessages(m));
  }

  async onConnectionUpdate(update) {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      this.status = 'qr';
      this.qrDataUrl = await QRCode.toDataURL(qr);
      logger.info({ sessionId: this.sessionId }, 'QR prêt');
    }

    if (connection === 'open') {
      this.status = 'connected';
      this.qrDataUrl = null;
      logger.info({ sessionId: this.sessionId }, 'session connectée');
    }

    if (connection === 'close') {
      const code = new Boom(lastDisconnect?.error)?.output?.statusCode;
      const shouldReconnect = code !== DisconnectReason.loggedOut;
      this.status = shouldReconnect ? 'connecting' : 'closed';
      logger.warn(
        { sessionId: this.sessionId, code, reconnect: shouldReconnect },
        'connexion fermée'
      );
      if (shouldReconnect) await this.start();
    }
  }

  async onIncomingMessages({ messages }) {
    if (this.status !== 'connected') return;

    for (const msg of messages) {
      if (!msg.message || msg.key.fromMe) continue;
      const jid = msg.key.remoteJid;
      if (!jid?.endsWith('@s.whatsapp.net')) continue; // ignore groupes/statuts

      const numero = jid.split('@')[0];
      const contenu =
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        '[message non textuel]';

      // Toute écriture passe par withTenant — RLS imposera tenant_id côté DB.
      await withTenant(this.tenantId, async (client) => {
        const { rows } = await client.query(
          'SELECT id FROM contacts WHERE numero = $1',
          [numero]
        );
        if (rows.length === 0) return; // pas un contact démarché

        const contactId = rows[0].id;
        await client.query(
          `INSERT INTO reponses (tenant_id, contact_id, contenu)
           VALUES (current_setting('app.current_tenant')::uuid, $1, $2)`,
          [contactId, contenu]
        );
        await client.query(
          `UPDATE contacts SET statut = 'repondu'
            WHERE id = $1 AND statut <> 'blacklist'`,
          [contactId]
        );
      });

      // Log sans contenu et sans numéro brut — la redaction Winston coupe
      // de toute façon, mais on évite même de passer la valeur.
      logger.info({ sessionId: this.sessionId }, 'réponse entrante traitée');
      // Produit 2 : déclenchement analyse IA Ollama via VPS dédié (hors fichier).
    }
  }

  async sendText(numero, text) {
    if (this.status !== 'connected') {
      throw new Error(`session ${this.sessionId} non connectée (statut=${this.status})`);
    }
    const jid = `${String(numero).replace(/[^\d]/g, '')}@s.whatsapp.net`;
    return this.sock.sendMessage(jid, { text });
  }

  async logout() {
    try { await this.sock?.logout(); } catch { /* socket déjà mort */ }
    this.status = 'closed';
  }
}

// -----------------------------------------------------------------------------
// Registre global des sessions actives, indexé par tenantId (UUID string).
// -----------------------------------------------------------------------------
const registry = new Map();

export async function loadAllActiveSessions() {
  // Lecture cross-tenant légitime : on tape la table de référence `tenants`
  // via le pool admin (rôle propriétaire), aucune table métier n'est touchée.
  const { rows } = await adminPool.query(
    'SELECT id, session_id, proxy_url FROM tenants WHERE actif = TRUE'
  );
  for (const row of rows) {
    await getOrStartSession({
      tenantId:  row.id,
      sessionId: row.session_id,
      proxyUrl:  row.proxy_url,
    });
  }
  logger.info({ count: rows.length }, 'sessions actives chargées');
}

export async function getOrStartSession({ tenantId, sessionId, proxyUrl }) {
  if (registry.has(tenantId)) return registry.get(tenantId);
  const s = new WhatsAppSession({ tenantId, sessionId, proxyUrl });
  registry.set(tenantId, s);
  await s.start();
  return s;
}

export function getSession(tenantId) {
  return registry.get(tenantId);
}

export function listSessions() {
  return [...registry.values()].map((s) => ({
    tenantId:  s.tenantId,
    sessionId: s.sessionId,
    status:    s.status,
  }));
}
