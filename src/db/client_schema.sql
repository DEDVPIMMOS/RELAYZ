-- Schéma appliqué à CHAQUE base client (warelay_client_<id>).
-- Garantit l'isolation totale : un client ne voit jamais les données d'un autre.

CREATE TABLE IF NOT EXISTS contacts (
  id            SERIAL PRIMARY KEY,
  prenom        TEXT NOT NULL,
  numero        TEXT NOT NULL UNIQUE,
  statut        TEXT NOT NULL DEFAULT 'nouveau'
                  CHECK (statut IN ('nouveau','envoye','repondu','pas_interesse','blacklist')),
  tags          TEXT[] DEFAULT '{}',
  date_ajout    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  date_dernier_envoi TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_contacts_statut ON contacts(statut);

CREATE TABLE IF NOT EXISTS campagnes (
  id            SERIAL PRIMARY KEY,
  nom           TEXT NOT NULL,
  templates     JSONB NOT NULL,        -- ex: ["Salut {{prenom}}, ...", "Hello {{prenom}}, ..."]
  statut        TEXT NOT NULL DEFAULT 'brouillon'
                  CHECK (statut IN ('brouillon','active','pause','terminee')),
  date_creation TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS messages_envoyes (
  id            SERIAL PRIMARY KEY,
  contact_id    INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  campagne_id   INTEGER NOT NULL REFERENCES campagnes(id) ON DELETE CASCADE,
  contenu       TEXT NOT NULL,
  statut        TEXT NOT NULL DEFAULT 'envoye'
                  CHECK (statut IN ('envoye','echec','lu','livre')),
  date_envoi    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  erreur        TEXT
);
CREATE INDEX IF NOT EXISTS idx_msg_contact ON messages_envoyes(contact_id);
CREATE INDEX IF NOT EXISTS idx_msg_campagne ON messages_envoyes(campagne_id);
CREATE INDEX IF NOT EXISTS idx_msg_date ON messages_envoyes(date_envoi);

CREATE TABLE IF NOT EXISTS reponses (
  id            SERIAL PRIMARY KEY,
  contact_id    INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  contenu       TEXT NOT NULL,
  analyse_ia    JSONB,  -- rempli par le Produit 2 (Ollama) : { interesse, produit, dispo, prix, chaleur }
  date_reception TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_reponses_contact ON reponses(contact_id);

-- File d'attente d'envoi : alimentée quand on lance une campagne,
-- consommée par le scheduler avec délais aléatoires 60-90s.
CREATE TABLE IF NOT EXISTS queue_envoi (
  id            SERIAL PRIMARY KEY,
  contact_id    INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  campagne_id   INTEGER NOT NULL REFERENCES campagnes(id) ON DELETE CASCADE,
  scheduled_at  TIMESTAMPTZ NOT NULL,
  statut        TEXT NOT NULL DEFAULT 'en_attente'
                  CHECK (statut IN ('en_attente','envoye','echec','annule')),
  tentatives    SMALLINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_queue_pending ON queue_envoi(statut, scheduled_at);
