-- =============================================================================
-- relayz — schéma RLS multi-tenant (mai 2026)
-- =============================================================================
-- Modèle : une seule base PostgreSQL `relayz`. Chaque ligne porte un tenant_id.
-- L'isolation cross-tenant repose sur Row Level Security forcée et un rôle
-- applicatif `relayz_app` configuré NOBYPASSRLS.
--
-- Préalables (à exécuter une fois, en super-utilisateur, hors de ce fichier) :
--   CREATE DATABASE relayz;
--   CREATE ROLE relayz_app  LOGIN PASSWORD '...' NOBYPASSRLS;
--   CREATE ROLE relayz_owner LOGIN PASSWORD '...' NOBYPASSRLS CREATEDB;
--   GRANT CONNECT ON DATABASE relayz TO relayz_app;
--
-- Ce script doit être exécuté SOUS relayz_owner (qui possède les tables).
-- L'app runtime se connecte sous relayz_app — qui hérite des GRANT en fin de
-- fichier mais ne peut JAMAIS bypasser RLS.
-- =============================================================================

-- Extension nécessaire pour gen_random_uuid().
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- Table tenants — index global. PAS de RLS (table de référence cross-tenant).
-- Accessible uniquement par relayz_owner et un endpoint admin authentifié.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenants (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nom             TEXT NOT NULL,
  email           TEXT NOT NULL UNIQUE,
  forfait         SMALLINT NOT NULL CHECK (forfait IN (1, 2)),
  session_id      TEXT NOT NULL UNIQUE,
  proxy_url       TEXT,
  actif           BOOLEAN NOT NULL DEFAULT TRUE,
  date_creation   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tenants_actif ON tenants(actif);

-- -----------------------------------------------------------------------------
-- Fonction utilitaire : récupère le tenant courant depuis le GUC
-- `app.current_tenant`. Lève une erreur si non positionné — meilleur que
-- retourner NULL silencieusement (un NULL passerait la policy à coup de
-- comparaison toujours fausse, mais on préfère un fail-fast explicite).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION current_tenant() RETURNS UUID
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v TEXT;
BEGIN
  v := current_setting('app.current_tenant', true);
  IF v IS NULL OR v = '' THEN
    RAISE EXCEPTION 'app.current_tenant non positionné — utiliser withTenant()'
      USING ERRCODE = '42501';
  END IF;
  RETURN v::uuid;
END;
$$;

-- =============================================================================
-- Tables métier — toutes portent tenant_id et activent RLS forcée.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- contacts
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS contacts (
  id                  BIGSERIAL PRIMARY KEY,
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  prenom              TEXT NOT NULL,
  numero              TEXT NOT NULL,
  statut              TEXT NOT NULL DEFAULT 'nouveau'
                        CHECK (statut IN ('nouveau','envoye','repondu','pas_interesse','blacklist')),
  tags                TEXT[] NOT NULL DEFAULT '{}',
  date_ajout          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  date_dernier_envoi  TIMESTAMPTZ,
  UNIQUE (tenant_id, numero)
);
CREATE INDEX IF NOT EXISTS idx_contacts_tenant_statut ON contacts(tenant_id, statut);

ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE contacts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS contacts_tenant_isolation ON contacts;
CREATE POLICY contacts_tenant_isolation ON contacts
  AS PERMISSIVE
  FOR ALL
  TO relayz_app
  USING      (tenant_id = current_tenant())
  WITH CHECK (tenant_id = current_tenant());

-- -----------------------------------------------------------------------------
-- campagnes
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS campagnes (
  id              BIGSERIAL PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nom             TEXT NOT NULL,
  templates       JSONB NOT NULL,
  statut          TEXT NOT NULL DEFAULT 'brouillon'
                    CHECK (statut IN ('brouillon','active','pause','terminee')),
  date_creation   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_campagnes_tenant ON campagnes(tenant_id);

ALTER TABLE campagnes ENABLE ROW LEVEL SECURITY;
ALTER TABLE campagnes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS campagnes_tenant_isolation ON campagnes;
CREATE POLICY campagnes_tenant_isolation ON campagnes
  AS PERMISSIVE
  FOR ALL
  TO relayz_app
  USING      (tenant_id = current_tenant())
  WITH CHECK (tenant_id = current_tenant());

-- -----------------------------------------------------------------------------
-- messages_envoyes
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS messages_envoyes (
  id              BIGSERIAL PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id      BIGINT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  campagne_id     BIGINT NOT NULL REFERENCES campagnes(id) ON DELETE CASCADE,
  contenu         TEXT NOT NULL,
  statut          TEXT NOT NULL DEFAULT 'envoye'
                    CHECK (statut IN ('envoye','echec','lu','livre')),
  date_envoi      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  erreur          TEXT
);
CREATE INDEX IF NOT EXISTS idx_msg_tenant_contact   ON messages_envoyes(tenant_id, contact_id);
CREATE INDEX IF NOT EXISTS idx_msg_tenant_campagne  ON messages_envoyes(tenant_id, campagne_id);
CREATE INDEX IF NOT EXISTS idx_msg_tenant_date      ON messages_envoyes(tenant_id, date_envoi);

ALTER TABLE messages_envoyes ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages_envoyes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS messages_envoyes_tenant_isolation ON messages_envoyes;
CREATE POLICY messages_envoyes_tenant_isolation ON messages_envoyes
  AS PERMISSIVE
  FOR ALL
  TO relayz_app
  USING      (tenant_id = current_tenant())
  WITH CHECK (tenant_id = current_tenant());

-- -----------------------------------------------------------------------------
-- reponses
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reponses (
  id                BIGSERIAL PRIMARY KEY,
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id        BIGINT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  contenu           TEXT NOT NULL,
  analyse_ia        JSONB,
  date_reception    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_reponses_tenant_contact ON reponses(tenant_id, contact_id);

ALTER TABLE reponses ENABLE ROW LEVEL SECURITY;
ALTER TABLE reponses FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS reponses_tenant_isolation ON reponses;
CREATE POLICY reponses_tenant_isolation ON reponses
  AS PERMISSIVE
  FOR ALL
  TO relayz_app
  USING      (tenant_id = current_tenant())
  WITH CHECK (tenant_id = current_tenant());

-- -----------------------------------------------------------------------------
-- queue_envoi
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS queue_envoi (
  id              BIGSERIAL PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id      BIGINT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  campagne_id     BIGINT NOT NULL REFERENCES campagnes(id) ON DELETE CASCADE,
  scheduled_at    TIMESTAMPTZ NOT NULL,
  statut          TEXT NOT NULL DEFAULT 'en_attente'
                    CHECK (statut IN ('en_attente','envoye','echec','annule')),
  tentatives      SMALLINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_queue_tenant_pending ON queue_envoi(tenant_id, statut, scheduled_at);

ALTER TABLE queue_envoi ENABLE ROW LEVEL SECURITY;
ALTER TABLE queue_envoi FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS queue_envoi_tenant_isolation ON queue_envoi;
CREATE POLICY queue_envoi_tenant_isolation ON queue_envoi
  AS PERMISSIVE
  FOR ALL
  TO relayz_app
  USING      (tenant_id = current_tenant())
  WITH CHECK (tenant_id = current_tenant());

-- =============================================================================
-- GRANTs — relayz_app n'a que ce qui lui est strictement nécessaire.
-- =============================================================================

-- Lecture seule sur tenants pour résoudre session_id → tenant_id au boot
-- (jamais utilisé pour mutation côté app runtime).
GRANT SELECT ON tenants TO relayz_app;

-- CRUD sur les tables métier (RLS s'occupe du filtrage).
GRANT SELECT, INSERT, UPDATE, DELETE ON
  contacts, campagnes, messages_envoyes, reponses, queue_envoi
  TO relayz_app;

-- Séquences associées aux BIGSERIAL.
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO relayz_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO relayz_app;

-- =============================================================================
-- Sanity checks (à exécuter manuellement après migration)
-- =============================================================================
-- SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname = 'relayz_app';
--   → rolbypassrls = false
--
-- SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
-- WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
--   AND relname IN ('contacts','campagnes','messages_envoyes','reponses','queue_envoi');
--   → relrowsecurity = true ET relforcerowsecurity = true pour toutes
