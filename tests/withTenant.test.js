// =============================================================================
// withTenant — garde-fous (toujours) + isolation RLS réelle (gated DB)
// =============================================================================
// Les tests d'isolation RLS nécessitent un PostgreSQL configuré avec les rôles
// relayz_app / relayz_owner et le schéma rls_schema.sql appliqué. Ils ne
// tournent que si RUN_DB_TESTS=1 (script `npm run test:db`). Sinon → skip,
// la suite reste verte sur une machine sans base.
// =============================================================================

import { withTenant } from '../src/config/database.js';

const VALID_UUID = '123e4567-e89b-12d3-a456-426614174000';

describe('withTenant — validation (sans DB)', () => {
  test('rejette un tenantId non-UUID avant toute connexion', async () => {
    await expect(withTenant('pas-un-uuid', async () => {})).rejects.toThrow(/UUID/i);
  });

  test('rejette un tenantId vide', async () => {
    await expect(withTenant('', async () => {})).rejects.toThrow();
  });

  test('rejette un callback manquant', async () => {
    await expect(withTenant(VALID_UUID, null)).rejects.toThrow();
  });
});

// -----------------------------------------------------------------------------
// Isolation RLS — gated.
// -----------------------------------------------------------------------------
const dbDescribe = process.env.RUN_DB_TESTS ? describe : describe.skip;

dbDescribe('withTenant — isolation RLS (DB réelle)', () => {
  let adminPool, pool, closeAllPools, provisionTenant;
  let tenantA, tenantB;

  beforeAll(async () => {
    ({ adminPool, pool, closeAllPools } = await import('../src/config/database.js'));
    ({ provisionTenant } = await import('../src/db/createClientDb.js'));

    tenantA = await provisionTenant({ nom: 'TestA', email: `a-${Date.now()}@t.test`, forfait: 1 });
    tenantB = await provisionTenant({ nom: 'TestB', email: `b-${Date.now()}@t.test`, forfait: 1 });

    await withTenant(tenantA.id, (c) =>
      c.query(
        `INSERT INTO contacts (tenant_id, prenom, numero)
         VALUES (current_setting('app.current_tenant')::uuid, 'AliceA', '33600000001')`
      ));
    await withTenant(tenantB.id, (c) =>
      c.query(
        `INSERT INTO contacts (tenant_id, prenom, numero)
         VALUES (current_setting('app.current_tenant')::uuid, 'BobB', '33600000002')`
      ));
  });

  afterAll(async () => {
    // CASCADE supprime les contacts liés.
    if (tenantA) await adminPool.query('DELETE FROM tenants WHERE id = $1', [tenantA.id]);
    if (tenantB) await adminPool.query('DELETE FROM tenants WHERE id = $1', [tenantB.id]);
    await closeAllPools();
  });

  test('un tenant ne voit que ses propres contacts', async () => {
    const aRows = await withTenant(tenantA.id, async (c) =>
      (await c.query('SELECT prenom FROM contacts')).rows);
    expect(aRows.map((r) => r.prenom)).toEqual(['AliceA']);

    const bRows = await withTenant(tenantB.id, async (c) =>
      (await c.query('SELECT prenom FROM contacts')).rows);
    expect(bRows.map((r) => r.prenom)).toEqual(['BobB']);
  });

  test('le contact d’un autre tenant est invisible même ciblé par numéro', async () => {
    const rows = await withTenant(tenantA.id, async (c) =>
      (await c.query('SELECT id FROM contacts WHERE numero = $1', ['33600000002'])).rows);
    expect(rows).toHaveLength(0);
  });

  test('une requête hors withTenant échoue (app.current_tenant non positionné)', async () => {
    // Le rôle applicatif (NOBYPASSRLS) + current_tenant() RAISE → erreur attendue.
    await expect(pool.query('SELECT * FROM contacts')).rejects.toThrow();
  });
});
