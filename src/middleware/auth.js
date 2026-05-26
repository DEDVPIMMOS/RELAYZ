// =============================================================================
// relayz — authentification admin
// =============================================================================
// Compare l'`ADMIN_TOKEN` reçu en header `Authorization: Bearer <token>` à
// la valeur d'environnement, en temps constant via crypto.timingSafeEqual.
// =============================================================================

import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';
import 'dotenv/config';

import { logger } from '../utils/logger.js';

const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const ADMIN_TOKEN_BUF = Buffer.from(ADMIN_TOKEN, 'utf8');

if (!ADMIN_TOKEN) {
  // Pas de crash : on logge un warning au boot puis on refuse tout en runtime.
  // Évite de tuer un déploiement en attente de provisioning.
  logger.warn('ADMIN_TOKEN absent — toutes les routes admin refuseront 401');
}

export function requireAdmin(req, res, next) {
  if (!ADMIN_TOKEN) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  const header = req.headers.authorization || '';
  const token  = header.startsWith('Bearer ') ? header.slice(7) : '';
  const tokenBuf = Buffer.from(token, 'utf8');

  // timingSafeEqual exige des buffers de même longueur. Si la longueur diffère,
  // on refuse, mais on appelle quand même timingSafeEqual sur deux buffers de
  // même taille (le buffer attendu contre lui-même) pour conserver un temps
  // de réponse identique au cas valide.
  if (tokenBuf.length !== ADMIN_TOKEN_BUF.length) {
    timingSafeEqual(ADMIN_TOKEN_BUF, ADMIN_TOKEN_BUF);
    return res.status(401).json({ error: 'unauthorized' });
  }

  if (!timingSafeEqual(tokenBuf, ADMIN_TOKEN_BUF)) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  return next();
}
