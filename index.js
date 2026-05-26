import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';

import { loadAllActiveSessions } from './src/sessions/sessionManager.js';
import { startScheduler } from './src/services/messageSender.js';

import clientsRouter from './src/routes/clients.js';
import sessionsRouter from './src/routes/sessions.js';
import contactsRouter from './src/routes/contacts.js';
import campagnesRouter from './src/routes/campagnes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => res.json({ ok: true, ts: Date.now() }));

app.use('/api/clients', clientsRouter);
app.use('/api/sessions', sessionsRouter);
app.use('/api', contactsRouter);   // /api/:clientId/contacts...
app.use('/api', campagnesRouter);  // /api/:clientId/campagnes...

app.use((err, _req, res, _next) => {
  console.error('[express]', err);
  res.status(500).json({ error: err.message });
});

const PORT = Number(process.env.PORT) || 3000;

async function main() {
  await loadAllActiveSessions();
  startScheduler();
  app.listen(PORT, () => {
    console.log(`\n🚀 Warelay sur http://localhost:${PORT}`);
    console.log(`   Dashboard : http://localhost:${PORT}/`);
    console.log(`   ADMIN_TOKEN requis pour /api/* (header Authorization: Bearer <token>)\n`);
  });
}

main().catch((e) => {
  console.error('[boot] fatal:', e);
  process.exit(1);
});
