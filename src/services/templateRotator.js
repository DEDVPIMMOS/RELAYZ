import { microVary } from '../utils/delays.js';

/**
 * Rend un template en remplaçant {{prenom}} etc., et applique une micro-variation
 * pour qu'aucun message ne soit strictement identique à un autre.
 */
export function renderTemplate(template, vars = {}) {
  let out = template;
  for (const [k, v] of Object.entries(vars)) {
    out = out.replaceAll(`{{${k}}}`, String(v ?? ''));
  }
  return microVary(out);
}

/**
 * Rotation : choisit un template en fonction du contact_id pour répartir uniformément,
 * + un peu d'aléatoire pour casser le pattern.
 */
export function pickTemplate(templates, contactId) {
  if (!Array.isArray(templates) || templates.length === 0) {
    throw new Error('Aucun template fourni');
  }
  const base = contactId % templates.length;
  const jitter = Math.random() < 0.3 ? 1 : 0;
  return templates[(base + jitter) % templates.length];
}
