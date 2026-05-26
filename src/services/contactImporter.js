// =============================================================================
// relayz — import contacts (RLS)
// =============================================================================

import { withTenant } from '../config/database.js';

/**
 * Parse un bloc texte copié-collé (1 contact par ligne).
 * Formats acceptés :
 *   "Prénom 0612345678"
 *   "Prénom;+33612345678"
 *   "Prénom,33612345678"
 *   "Prénom\t06 12 34 56 78"
 */
export function parseContactBlock(raw) {
  const lines = String(raw).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = [];
  const errors = [];

  for (const line of lines) {
    const parts = line
      .split(/[,;\t]|\s{2,}|\s+(?=\+?\d)/)
      .map((p) => p.trim())
      .filter(Boolean);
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

/**
 * Insertion bulk dans `contacts` pour un tenant donné.
 * RLS garantit que l'insertion ne peut viser qu'un seul tenant_id ; le
 * `current_setting('app.current_tenant')` est lu côté SQL pour remplir la
 * colonne, et la policy WITH CHECK refuserait toute autre valeur.
 */
export async function importContacts(tenantId, parsed) {
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { inserted: 0, skipped: 0 };
  }

  return withTenant(tenantId, async (client) => {
    const values = [];
    const params = [];
    parsed.forEach((c, i) => {
      params.push(`($${i * 2 + 1}, $${i * 2 + 2})`);
      values.push(c.prenom, c.numero);
    });

    const { rowCount } = await client.query(
      `INSERT INTO contacts (tenant_id, prenom, numero)
         SELECT current_setting('app.current_tenant')::uuid, v.prenom, v.numero
           FROM (VALUES ${params.join(',')}) AS v(prenom, numero)
         ON CONFLICT (tenant_id, numero) DO NOTHING`,
      values
    );

    return { inserted: rowCount, skipped: parsed.length - rowCount };
  });
}
