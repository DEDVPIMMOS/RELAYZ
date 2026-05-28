// =============================================================================
// Routes API — tests d'intégration (gated DB)
// =============================================================================
// Couvre le cycle complet d'un tenant via HTTP réel (supertest) :
//   POST /api/tenants → import contacts → campagne → stats, + contrôles d'auth.
//
// Nécessite PostgreSQL (rôles + schéma). Lancé via `npm run test:db`
// (RUN_DB_TESTS=1). Sinon → skip. Les endpoints touchant Baileys (GET .../qr
// réel) ne sont PAS testés en live (effet réseau WhatsApp) ; seul leur garde
// d'auth est vérifié.
// =============================================================================

import { jest } from '@jest/globals';

const ADMIN_TOKEN = 'test-admin-token-123';
const dbDescribe = process.env.RUN_DB_TESTS ? describe : describe.skip;

dbDescribe('Routes API (DB réelle)', () => {
  let request, app, adminPool, closeAllPools;
  let tenantId;

  beforeAll(async () => {
    process.env.ADMIN_TOKEN = ADMIN_TOKEN;
    const supertest = (await import('supertest')).default;
    ({ app } = await import('../index.js'));
    ({ adminPool, closeAllPools } = await import('../src/config/database.js'));
    request = supertest(app);
  });

  afterAll(async () => {
    if (tenantId) await adminPool.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    await closeAllPools();
  });

  const auth = (req) => req.set('Authorization', `Bearer ${ADMIN_TOKEN}`);

  test('refuse sans token (401)', async () => {
    await request.get('/api/tenants').expect(401);
  });

  test('POST /api/tenants crée un tenant', async () => {
    const res = await auth(request.post('/api/tenants')).send({
      nom: 'Boutique Test',
      email: `route-${Date.now()}@t.test`,
      forfait: 1,
    }).expect(201);
    expect(res.body).toHaveProperty('id');
    expect(res.body.session_id).toMatch(/^session_/);
    tenantId = res.body.id;
  });

  test('POST .../contacts/import importe et déduplique', async () => {
    const raw = 'Karim 0612345678\nLéa +33687654321\nKarim 0612345678';
    const res = await auth(request.post(`/api/tenants/${tenantId}/contacts/import`))
      .send({ raw }).expect(200);
    expect(res.body.inserted).toBe(2);
    expect(res.body.skipped).toBe(1);
  });

  test('GET .../contacts renvoie les contacts importés', async () => {
    const res = await auth(request.get(`/api/tenants/${tenantId}/contacts`)).expect(200);
    expect(res.body).toHaveLength(2);
    expect(res.body.every((c) => c.statut === 'nouveau')).toBe(true);
  });

  test('POST .../campagnes crée une campagne', async () => {
    const res = await auth(request.post(`/api/tenants/${tenantId}/campagnes`)).send({
      nom: 'Drop test',
      templates: ['Salut {{prenom}}', 'Hello {{prenom}}'],
    }).expect(201);
    expect(res.body).toHaveProperty('id');
    expect(res.body.statut).toBe('brouillon');
  });

  test('GET .../campagnes/stats renvoie un agrégat cohérent', async () => {
    const res = await auth(request.get(`/api/tenants/${tenantId}/campagnes/stats`)).expect(200);
    expect(res.body).toHaveProperty('envoyes_aujourdhui', 0);
    expect(res.body).toHaveProperty('file_en_attente', 0);
    const nouveau = res.body.contacts_par_statut.find((s) => s.statut === 'nouveau');
    expect(nouveau.n).toBe(2);
  });

  test('GET /api/sessions/:id/qr exige un token (401 sans déclencher Baileys)', async () => {
    await request.get(`/api/sessions/${tenantId}/qr`).expect(401);
  });

  test('tenantId invalide → 400', async () => {
    await auth(request.get('/api/tenants/pas-un-uuid/contacts')).expect(400);
  });
});
