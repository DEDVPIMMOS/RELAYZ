// =============================================================================
// relayz — bootstrap Express
// =============================================================================

import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import 'dotenv/config';

import { loadAllActiveSessions } from './src/sessions/sessionManager.js';
import { startScheduler } from './src/services/messageSender.js';
import { logger } from './src/utils/logger.js';

import tenantsRouter   from './src/routes/tenants.js';
import sessionsRouter  from './src/routes/sessions.js';
import contactsRouter  from './src/routes/contacts.js';
import campagnesRouter from './src/routes/campagnes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const app = express();

// -----------------------------------------------------------------------------
// Sécurité HTTP
// -----------------------------------------------------------------------------
app.disable('x-powered-by');
app.set('trust proxy', false); // Tailscale → pas de proxy à faire confiance.

// CSP et HSTS désactivés : le serveur tourne en HTTP nu (accès via Tailscale,
// pas de SSL). Le CSP par défaut de Helmet injecte `upgrade-insecure-requests`
// qui forcerait le navigateur à charger les assets en https:// → échec.
// À réactiver le jour où relayz passe derrière du TLS (Caddy/Nginx).
app.use(helmet({ hsts: false, contentSecurityPolicy: false, originAgentCluster: false }));

// Rate limit global sur /api/*. 300 requêtes / 15 min / IP : large pour le
// dashboard, suffisamment serré pour bloquer du brute-force ADMIN_TOKEN.
app.use('/api', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
}));

// -----------------------------------------------------------------------------
// Body parsing
// -----------------------------------------------------------------------------
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// -----------------------------------------------------------------------------
// Routes
// -----------------------------------------------------------------------------
app.get('/api/health', (_req, res) => res.json({ ok: true, ts: Date.now() }));

app.use('/api/tenants',  tenantsRouter);
app.use('/api/sessions', sessionsRouter);
// Sous-routes tenant — :tenantId hérité via mergeParams dans chaque router.
app.use('/api/tenants/:tenantId/contacts',  contactsRouter);
app.use('/api/tenants/:tenantId/campagnes', campagnesRouter);

// -----------------------------------------------------------------------------
// Error handler — ne fuite jamais la stack en prod.
// -----------------------------------------------------------------------------
app.use((err, _req, res, _next) => {
  logger.error({ err: err.message, stack: err.stack }, 'erreur HTTP non rattrapée');
  res.status(500).json({ error: 'internal' });
});

// -----------------------------------------------------------------------------
// Boot
// -----------------------------------------------------------------------------
const PORT = Number(process.env.PORT) || 3000;

async function main() {
  await loadAllActiveSessions();
  startScheduler();
  app.listen(PORT, () => {
    logger.info({ port: PORT }, 'relayz démarré');
  });
}

// N'amorce les sessions / le scheduler / le listen QUE si le fichier est
// exécuté directement (node index.js, pm2). À l'import (tests), on n'expose
// que `app` sans effet de bord réseau.
const isDirectRun = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((err) => {
    logger.error({ err: err.message, stack: err.stack }, 'boot fatal');
    process.exit(1);
  });
}
