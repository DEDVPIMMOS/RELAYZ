import { getClientPool } from '../config/database.js';

/**
 * Parse un bloc texte copié-collé (1 contact par ligne).
 * Formats acceptés :
 *   "Prénom 0612345678"
 *   "Prénom;+33612345678"
 *   "Prénom,33612345678"
 *   "Prénom\t06 12 34 56 78"
 */
export function parseContactBlock(raw) {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = [];
  const errors = [];

  for (const line of lines) {
    const parts = line.split(/[,;\t]|\s{2,}|\s+(?=\+?\d)/).map((p) => p.trim()).filter(Boolean);
    if (parts.length < 2) {
      errors.push({ line, reason: 'format invalide' });
      continue;
    }
    const prenom = parts.slice(0, parts.length - 1).join(' ');
    const numeroBrut = parts.at(-1);
    const numero = normalizePhone(numeroBrut);
    if (!numero) {
      errors.push({ line, reason: 'numéro invalide' });
      continue;
    }
    out.push({ prenom, numero });
  }
  return { contacts: out, errors };
}

/** Normalise vers format international sans + ni espaces. FR par défaut. */
export function normalizePhone(input, defaultCountry = '33') {
  if (!input) return null;
  let s = String(input).replace(/[\s().-]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  if (s.startsWith('00')) s = s.slice(2);
  if (s.startsWith('0') && defaultCountry) s = defaultCountry + s.slice(1);
  if (!/^\d{8,15}$/.test(s)) return null;
  return s;
}

export async function importContacts(clientDbName, parsed) {
  if (parsed.length === 0) return { inserted: 0, skipped: 0 };
  const pool = getClientPool(clientDbName);

  // Insertion en bulk avec ON CONFLICT DO NOTHING sur numero (UNIQUE).
  const values = [];
  const params = [];
  parsed.forEach((c, i) => {
    params.push(`($${i * 2 + 1}, $${i * 2 + 2})`);
    values.push(c.prenom, c.numero);
  });
  const { rowCount } = await pool.query(
    `INSERT INTO contacts (prenom, numero) VALUES ${params.join(',')}
       ON CONFLICT (numero) DO NOTHING`,
    values
  );
  return { inserted: rowCount, skipped: parsed.length - rowCount };
}
