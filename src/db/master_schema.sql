-- Master DB — index global des clients Warelay.
-- Chaque client a ENSUITE sa propre base PostgreSQL isolée (warelay_client_<id>)
-- créée via src/db/createClientDb.js.

CREATE TABLE IF NOT EXISTS clients (
  id              SERIAL PRIMARY KEY,
  nom             TEXT NOT NULL,
  email           TEXT NOT NULL UNIQUE,
  forfait         SMALLINT NOT NULL CHECK (forfait IN (1, 2)),
  db_name         TEXT NOT NULL UNIQUE,
  session_id      TEXT NOT NULL UNIQUE,
  proxy_url       TEXT,
  actif           BOOLEAN NOT NULL DEFAULT TRUE,
  date_creation   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_clients_actif ON clients(actif);
