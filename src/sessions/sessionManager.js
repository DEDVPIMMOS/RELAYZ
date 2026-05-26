import path from 'node:path';
import fs from 'node:fs/promises';
import {
  default as makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import qrcodeTerminal from 'qrcode-terminal';
import QRCode from 'qrcode';
import pino from 'pino';
import { SocksProxyAgent } from 'socks-proxy-agent';
import 'dotenv/config';

import { masterPool, getClientPool } from '../config/database.js';

const SESSIONS_DIR = process.env.SESSIONS_DIR || './sessions_data';

/**
 * Une instance par session WhatsApp. Isolée : un crash/ban d'une session
 * n'affecte aucune autre.
 */
class WhatsAppSession {
  constructor({ clientId, sessionId, dbName, proxyUrl }) {
    this.clientId = clientId;
    this.sessionId = sessionId;
    this.dbName = dbName;
    this.proxyUrl = proxyUrl;
    this.sock = null;
    this.qrDataUrl = null;     // base64 PNG pour l'UI web
    this.qrAscii = null;       // version terminal
    this.status = 'idle';      // idle | connecting | qr | connected | closed
    this.logger = pino({ level: 'warn' }).child({ session: sessionId });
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
      logger: this.logger,
      printQRInTerminal: false,
      browser: ['Warelay', 'Chrome', '1.0'],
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
      this.qrAscii = '';
      qrcodeTerminal.generate(qr, { small: true }, (str) => {
        this.qrAscii = str;
        console.log(`\n[${this.sessionId}] Scanne ce QR :\n${str}`);
      });
      this.qrDataUrl = await QRCode.toDataURL(qr);
    }

    if (connection === 'open') {
      this.status = 'connected';
      this.qrDataUrl = null;
      this.qrAscii = null;
      console.log(`[${this.sessionId}] ✅ connecté`);
    }

    if (connection === 'close') {
      const code = new Boom(lastDisconnect?.error)?.output?.statusCode;
      const shouldReconnect = code !== DisconnectReason.loggedOut;
      this.status = shouldReconnect ? 'connecting' : 'closed';
      console.log(`[${this.sessionId}] connexion fermée (code=${code}), reconnect=${shouldReconnect}`);
      if (shouldReconnect) await this.start();
    }
  }

  async onIncomingMessages({ messages }) {
    if (this.status !== 'connected') return;
    const pool = getClientPool(this.dbName);

    for (const msg of messages) {
      if (!msg.message || msg.key.fromMe) continue;
      const jid = msg.key.remoteJid;
      if (!jid?.endsWith('@s.whatsapp.net')) continue; // ignore groupes/statuts

      const numero = jid.split('@')[0];
      const contenu =
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        '[message non textuel]';

      const { rows } = await pool.query(
        'SELECT id FROM contacts WHERE numero = $1',
        [numero]
      );
      if (rows.length === 0) continue; // pas un contact qu'on a démarché

      const contactId = rows[0].id;
      await pool.query(
        `INSERT INTO reponses (contact_id, contenu) VALUES ($1, $2)`,
        [contactId, contenu]
      );
      await pool.query(
        `UPDATE contacts SET statut = 'repondu' WHERE id = $1 AND statut <> 'blacklist'`,
        [contactId]
      );
      console.log(`[${this.sessionId}] ← réponse de ${numero}`);
      // Produit 2 : déclencher analyse IA Ollama ici.
    }
  }

  async sendText(numero, text) {
    if (this.status !== 'connected') {
      throw new Error(`session ${this.sessionId} non connectée (statut=${this.status})`);
    }
    const jid = `${numero.replace(/[^\d]/g, '')}@s.whatsapp.net`;
    return this.sock.sendMessage(jid, { text });
  }

  async logout() {
    try { await this.sock?.logout(); } catch {}
    this.status = 'closed';
  }
}

/** Registre global des sessions actives, indexé par clientId. */
const registry = new Map();

export async function loadAllActiveSessions() {
  const { rows } = await masterPool.query(
    'SELECT id, session_id, db_name, proxy_url FROM clients WHERE actif = TRUE'
  );
  for (const row of rows) {
    await getOrStartSession({
      clientId: row.id,
      sessionId: row.session_id,
      dbName: row.db_name,
      proxyUrl: row.proxy_url,
    });
  }
  console.log(`[sessions] ${rows.length} session(s) lancée(s)`);
}

export async function getOrStartSession({ clientId, sessionId, dbName, proxyUrl }) {
  if (registry.has(clientId)) return registry.get(clientId);
  const s = new WhatsAppSession({ clientId, sessionId, dbName, proxyUrl });
  registry.set(clientId, s);
  await s.start();
  return s;
}

export function getSession(clientId) {
  return registry.get(Number(clientId));
}

export function listSessions() {
  return [...registry.values()].map((s) => ({
    clientId: s.clientId,
    sessionId: s.sessionId,
    status: s.status,
  }));
}
