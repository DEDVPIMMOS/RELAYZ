// =============================================================================
// relayz — logger Winston avec redaction PII
// =============================================================================
// Seul logger persistant de l'application. PM2 écrit stdout sur /dev/null :
// si une donnée n'est pas passée à ce logger, elle n'est nulle part.
//
// Redaction automatique avant écriture :
//   - numéros de téléphone (E.164 et formats libres ≥ 9 chiffres)
//   - JIDs WhatsApp (*@s.whatsapp.net, *@g.us, *@lid, *@broadcast)
//   - emails
//
// Toute valeur loggée (string OU objet sérialisé) est passée par la redaction.
// La redaction est volontairement agressive : mieux vaut un faux positif
// remplacé par [REDACTED] qu'un numéro client en clair sur disque.
// =============================================================================

import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import winston from 'winston';

const LOG_DIR   = process.env.LOG_DIR   || '/var/log/relayz';
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';

// Crée le répertoire de logs si absent — fallback /tmp en dev local.
let effectiveLogDir = LOG_DIR;
try {
  fs.mkdirSync(LOG_DIR, { recursive: true });
} catch {
  effectiveLogDir = path.join(os.tmpdir(), 'relayz-logs');
  fs.mkdirSync(effectiveLogDir, { recursive: true });
}

// -----------------------------------------------------------------------------
// Expressions de redaction PII
// -----------------------------------------------------------------------------
// Numéro de téléphone : 9 à 15 chiffres, optionnellement préfixés '+',
// avec espaces/points/tirets/parenthèses internes.
const PHONE_RE = /(\+?\d[\d\s().-]{8,20}\d)/g;

// JID WhatsApp : suite de chiffres ou alphanumérique avant un suffixe connu.
const JID_RE = /\b[\w.-]+@(?:s\.whatsapp\.net|g\.us|lid|broadcast|c\.us)\b/gi;

// Email standard.
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;

function redactString(str) {
  if (typeof str !== 'string' || str.length === 0) return str;
  return str
    .replace(JID_RE,   '[REDACTED_JID]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]')
    .replace(PHONE_RE, '[REDACTED_PHONE]');
}

// Traverse récursivement un objet et redacte les chaînes. Préserve la
// structure (objets, tableaux, primitives non-string). Détecte les cycles.
function redactDeep(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((v) => redactDeep(v, seen));
  }

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = redactDeep(v, seen);
  }
  return out;
}

// -----------------------------------------------------------------------------
// Format Winston : on redacte AVANT que le message soit sérialisé sur disque.
// -----------------------------------------------------------------------------
const redactFormat = winston.format((info) => {
  if (typeof info.message === 'string') {
    info.message = redactString(info.message);
  } else if (info.message && typeof info.message === 'object') {
    info.message = redactDeep(info.message);
  }
  // Champs additionnels (objet passé en 1er argument logger.info({...}, '...')).
  for (const key of Object.keys(info)) {
    if (key === 'level' || key === 'message' || key === 'timestamp') continue;
    info[key] = redactDeep(info[key]);
  }
  return info;
})();

const transports = [
  new winston.transports.File({
    filename: path.join(effectiveLogDir, 'relayz.log'),
    maxsize: 20 * 1024 * 1024, // 20 Mio
    maxFiles: 7,
    tailable: true,
  }),
  new winston.transports.File({
    filename: path.join(effectiveLogDir, 'relayz-error.log'),
    level: 'error',
    maxsize: 20 * 1024 * 1024,
    maxFiles: 7,
    tailable: true,
  }),
];

// En développement uniquement on autorise une sortie console — toujours
// redactée. Détecté par NODE_ENV !== 'production'.
if (process.env.NODE_ENV !== 'production') {
  transports.push(new winston.transports.Console({
    format: winston.format.combine(
      redactFormat,
      winston.format.colorize(),
      winston.format.timestamp({ format: 'HH:mm:ss' }),
      winston.format.printf(({ level, message, timestamp, ...rest }) => {
        const meta = Object.keys(rest).length ? ' ' + JSON.stringify(rest) : '';
        return `${timestamp} ${level} ${typeof message === 'string' ? message : JSON.stringify(message)}${meta}`;
      })
    ),
  }));
}

export const logger = winston.createLogger({
  level: LOG_LEVEL,
  format: winston.format.combine(
    redactFormat,
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports,
  // Pas d'exit auto sur exception non gérée — laissé à index.js qui décide.
  exitOnError: false,
});

// Exporté pour les tests unitaires de redaction.
export const _internal = { redactString, redactDeep };
