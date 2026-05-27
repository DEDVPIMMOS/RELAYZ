#!/bin/bash
# =============================================================================
# relayz — init PostgreSQL pour Docker
# =============================================================================
# Exécuté UNE SEULE FOIS au premier démarrage du conteneur (docker-entrypoint
# n'exécute pas les scripts si /var/lib/postgresql/data contient déjà des
# données).
#
# Crée :
#   - rôle `relayz_owner` : propriétaire des tables (DDL/migrations).
#       NOBYPASSRLS pour rester soumis aux policies, CREATEDB pour permettre
#       les migrations futures.
#   - rôle `relayz_app`   : runtime applicatif. NOBYPASSRLS — la garantie
#       d'isolation cross-tenant repose sur ce flag.
#   - base `relayz` ownée par relayz_owner.
#   - applique src/db/rls_schema.sql sous relayz_owner (les tables sont donc
#       sa propriété ; les GRANT pour relayz_app sont dans le SQL).
# =============================================================================

set -euo pipefail

: "${RELAYZ_OWNER_PASSWORD:?RELAYZ_OWNER_PASSWORD doit être défini}"
: "${RELAYZ_APP_PASSWORD:?RELAYZ_APP_PASSWORD doit être défini}"

echo "[relayz-init] création des rôles + base"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<-EOSQL
  CREATE ROLE relayz_owner
    LOGIN PASSWORD '${RELAYZ_OWNER_PASSWORD}'
    NOBYPASSRLS CREATEDB;

  CREATE ROLE relayz_app
    LOGIN PASSWORD '${RELAYZ_APP_PASSWORD}'
    NOBYPASSRLS;

  CREATE DATABASE relayz OWNER relayz_owner;
  GRANT CONNECT ON DATABASE relayz TO relayz_app;
EOSQL

echo "[relayz-init] chargement du schéma RLS"
PGPASSWORD="$RELAYZ_OWNER_PASSWORD" psql -v ON_ERROR_STOP=1 \
  -h localhost -p 5432 \
  -U relayz_owner -d relayz \
  -f /relayz-sql/rls_schema.sql

echo "[relayz-init] vérification RLS"
PGPASSWORD="$RELAYZ_OWNER_PASSWORD" psql -v ON_ERROR_STOP=1 \
  -h localhost -p 5432 \
  -U relayz_owner -d relayz <<-EOSQL
  SELECT relname, relrowsecurity AS rls, relforcerowsecurity AS forced
    FROM pg_class
   WHERE relkind = 'r'
     AND relnamespace = 'public'::regnamespace
     AND relname IN ('contacts','campagnes','messages_envoyes','reponses','queue_envoi')
   ORDER BY relname;

  SELECT rolname, rolbypassrls FROM pg_roles
   WHERE rolname IN ('relayz_app','relayz_owner');
EOSQL

echo "[relayz-init] OK"
