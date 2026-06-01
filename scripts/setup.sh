#!/usr/bin/env bash
# =============================================================================
# relayz — provisioning automatisé (Ubuntu 22.04 / Debian 12 / Raspberry Pi OS)
# =============================================================================
# Idempotent : peut être relancé sans rien casser. Détecte ce qui existe déjà
# et ne refait que le manquant.
#
# Usage :
#   sudo bash scripts/setup.sh
#
# Variables d'env utilisables (sinon générées aléatoirement) :
#   RELAYZ_DIR          dossier d'install (défaut: répertoire courant)
#   RELAYZ_USER         utilisateur système qui possède l'app (défaut: l'appelant
#                       courant ou 'relayz' s'il n'existe pas)
#   PG_APP_PASSWORD     mot de passe rôle relayz_app
#   PG_ADMIN_PASSWORD   mot de passe rôle relayz_owner
#   ADMIN_TOKEN         token admin du dashboard
#   SKIP_PG_INSTALL=1   suppose Postgres déjà présent
#   SKIP_NODE_INSTALL=1 suppose Node ≥ 20 déjà présent
# =============================================================================

set -euo pipefail

# ----- helpers ---------------------------------------------------------------
RED='\033[31m'; GRN='\033[32m'; YLW='\033[33m'; CYN='\033[36m'; RST='\033[0m'
log()  { echo -e "${CYN}[setup]${RST} $*"; }
ok()   { echo -e "${GRN}[ok]${RST}    $*"; }
warn() { echo -e "${YLW}[warn]${RST}  $*"; }
die()  { echo -e "${RED}[fatal]${RST} $*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Lance ce script en root : sudo bash scripts/setup.sh"

# ----- chemins / utilisateur -------------------------------------------------
RELAYZ_DIR="${RELAYZ_DIR:-$(pwd)}"
[[ -f "$RELAYZ_DIR/package.json" ]] || die "package.json introuvable dans $RELAYZ_DIR — lance depuis la racine du repo"

# Utilisateur propriétaire de l'app. Par défaut : utilisateur qui a lancé sudo,
# sinon 'relayz' (créé si absent).
RELAYZ_USER="${RELAYZ_USER:-${SUDO_USER:-relayz}}"
if ! id -u "$RELAYZ_USER" >/dev/null 2>&1; then
  log "création de l'utilisateur système $RELAYZ_USER"
  useradd --system --create-home --shell /bin/bash "$RELAYZ_USER"
fi
log "utilisateur applicatif : $RELAYZ_USER"
log "dossier app            : $RELAYZ_DIR"

# ----- 1. dépendances système ------------------------------------------------
log "installation des paquets système"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git curl ca-certificates gnupg build-essential python3 \
                      openssl ufw logrotate >/dev/null
ok "paquets système OK"

# ----- 2. Node.js 20 ---------------------------------------------------------
if [[ "${SKIP_NODE_INSTALL:-0}" == "1" ]]; then
  log "Node : skip (SKIP_NODE_INSTALL=1)"
elif command -v node >/dev/null && [[ "$(node -v | sed 's/v//;s/\..*//')" -ge 20 ]]; then
  ok "Node $(node -v) déjà installé"
else
  log "installation de Node.js 20 (NodeSource)"
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
  ok "Node $(node -v) installé"
fi

# ----- 3. PostgreSQL 16 ------------------------------------------------------
if [[ "${SKIP_PG_INSTALL:-0}" == "1" ]]; then
  log "PostgreSQL : skip (SKIP_PG_INSTALL=1)"
elif command -v psql >/dev/null && systemctl is-active --quiet postgresql; then
  ok "PostgreSQL déjà installé et actif"
else
  log "installation de PostgreSQL 16 (pgdg)"
  install -d /usr/share/postgresql-common/pgdg
  curl -fsSLo /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    https://www.postgresql.org/media/keys/ACCC4CF8.asc
  CODENAME="$(. /etc/os-release && echo "$VERSION_CODENAME")"
  echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${CODENAME}-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list
  apt-get update -qq
  apt-get install -y -qq postgresql-16 >/dev/null
  systemctl enable --now postgresql >/dev/null
  ok "PostgreSQL 16 installé et démarré"
fi

# ----- 4. Mots de passe + token ---------------------------------------------
rand32() { openssl rand -base64 32 | tr -d '/+=\n' | head -c 32; }
rand48() { openssl rand -base64 48 | tr -d '\n'; }

PG_APP_PASSWORD="${PG_APP_PASSWORD:-$(rand32)}"
PG_ADMIN_PASSWORD="${PG_ADMIN_PASSWORD:-$(rand32)}"
ADMIN_TOKEN="${ADMIN_TOKEN:-$(rand48)}"

# ----- 5. Rôles + base + schéma RLS -----------------------------------------
EXISTS_OWNER=$(sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='relayz_owner'" || echo "")
EXISTS_APP=$(sudo -u postgres psql -tAc   "SELECT 1 FROM pg_roles WHERE rolname='relayz_app'"   || echo "")
EXISTS_DB=$(sudo -u postgres psql -tAc    "SELECT 1 FROM pg_database WHERE datname='relayz'"    || echo "")

if [[ -n "$EXISTS_OWNER" ]]; then
  warn "relayz_owner existe déjà — mot de passe inchangé (utilise le tien dans .env)"
else
  log "création du rôle relayz_owner"
  sudo -u postgres psql -v ON_ERROR_STOP=1 \
    -c "CREATE ROLE relayz_owner LOGIN PASSWORD '${PG_ADMIN_PASSWORD}' NOBYPASSRLS CREATEDB;"
fi

if [[ -n "$EXISTS_APP" ]]; then
  warn "relayz_app existe déjà — mot de passe inchangé"
else
  log "création du rôle relayz_app"
  sudo -u postgres psql -v ON_ERROR_STOP=1 \
    -c "CREATE ROLE relayz_app LOGIN PASSWORD '${PG_APP_PASSWORD}' NOBYPASSRLS;"
fi

if [[ -n "$EXISTS_DB" ]]; then
  ok "base relayz existe déjà"
else
  log "création de la base relayz"
  sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE DATABASE relayz OWNER relayz_owner;"
  sudo -u postgres psql -v ON_ERROR_STOP=1 -c "GRANT CONNECT ON DATABASE relayz TO relayz_app;"
fi

log "application du schéma RLS (idempotent grâce aux IF NOT EXISTS / DROP POLICY)"
PGPASSWORD="$PG_ADMIN_PASSWORD" psql -v ON_ERROR_STOP=1 \
  -h 127.0.0.1 -U relayz_owner -d relayz \
  -f "$RELAYZ_DIR/src/db/rls_schema.sql" >/dev/null
ok "schéma RLS appliqué"

# Sanity check — non bloquant, juste informatif.
log "vérification RLS"
PGPASSWORD="$PG_ADMIN_PASSWORD" psql -h 127.0.0.1 -U relayz_owner -d relayz <<'SQL' || true
\echo --- RLS sur les 5 tables (rls=t, forced=t) ---
SELECT relname, relrowsecurity AS rls, relforcerowsecurity AS forced
  FROM pg_class
 WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
   AND relname IN ('contacts','campagnes','messages_envoyes','reponses','queue_envoi')
 ORDER BY relname;
\echo --- Rôles (rolbypassrls doit être f) ---
SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname IN ('relayz_app','relayz_owner');
SQL

# ----- 6. App : dépendances + .env + dossiers --------------------------------
chown -R "$RELAYZ_USER:$RELAYZ_USER" "$RELAYZ_DIR"

log "installation des dépendances Node (prod uniquement)"
sudo -u "$RELAYZ_USER" -H bash -c "cd '$RELAYZ_DIR' && npm ci --omit=dev --no-audit --no-fund" \
  || sudo -u "$RELAYZ_USER" -H bash -c "cd '$RELAYZ_DIR' && npm install --omit=dev --no-audit --no-fund"
ok "dépendances installées"

if [[ -f "$RELAYZ_DIR/.env" ]]; then
  warn ".env existe déjà — pas écrasé. Vérifie qu'il contient les bons mots de passe."
else
  log "génération de .env"
  cat > "$RELAYZ_DIR/.env" <<EOF
# Généré par scripts/setup.sh — $(date -u +%FT%TZ)
PORT=3000
NODE_ENV=production
LOG_LEVEL=info
LOG_DIR=/var/log/relayz

PG_HOST=127.0.0.1
PG_PORT=5432
PG_DATABASE=relayz
PG_APP_USER=relayz_app
PG_APP_PASSWORD=${PG_APP_PASSWORD}
PG_ADMIN_USER=relayz_owner
PG_ADMIN_PASSWORD=${PG_ADMIN_PASSWORD}
PG_POOL_MAX=10
PG_STATEMENT_TIMEOUT_MS=15000

DAILY_MESSAGE_LIMIT=200
DELAY_MIN_SECONDS=60
DELAY_MAX_SECONDS=90
SEND_WINDOW_START_HOUR=9
SEND_WINDOW_END_HOUR=13
SCHEDULER_TICK_MS=15000

SESSIONS_DIR=${RELAYZ_DIR}/sessions_data
DEFAULT_PROXY=

ADMIN_TOKEN=${ADMIN_TOKEN}
EOF
  chmod 600 "$RELAYZ_DIR/.env"
  chown "$RELAYZ_USER:$RELAYZ_USER" "$RELAYZ_DIR/.env"
  ok ".env créé (chmod 600)"
fi

log "création des dossiers logs et sessions"
install -d -m 750 -o "$RELAYZ_USER" -g "$RELAYZ_USER" /var/log/relayz
install -d -m 700 -o "$RELAYZ_USER" -g "$RELAYZ_USER" "$RELAYZ_DIR/sessions_data"

# Logrotate complémentaire (Winston gère sa propre rotation ; ceci couvre
# pm2-error.log et les vieux fichiers Winston > 7).
if [[ ! -f /etc/logrotate.d/relayz ]]; then
  cat > /etc/logrotate.d/relayz <<'EOF'
/var/log/relayz/*.log {
  weekly
  rotate 4
  compress
  missingok
  notifempty
  copytruncate
}
EOF
  ok "logrotate /etc/logrotate.d/relayz"
fi

# ----- 7. PM2 + startup ------------------------------------------------------
if ! command -v pm2 >/dev/null; then
  log "installation de PM2 (global)"
  npm install -g pm2 >/dev/null
fi

log "démarrage relayz sous PM2 (utilisateur $RELAYZ_USER)"
sudo -u "$RELAYZ_USER" -H bash -c "cd '$RELAYZ_DIR' && pm2 delete relayz 2>/dev/null; pm2 start ecosystem.config.cjs && pm2 save"

# Génère + applique la commande systemd de startup au boot (env -i pour
# capturer la sortie sans le shell interactif).
log "configuration du démarrage au boot"
STARTUP_CMD=$(pm2 startup systemd -u "$RELAYZ_USER" --hp "$(eval echo ~"$RELAYZ_USER")" 2>&1 \
              | grep -E '^sudo ' | tail -1 || true)
if [[ -n "$STARTUP_CMD" ]]; then
  eval "$STARTUP_CMD" >/dev/null || warn "startup systemd : exécute manuellement : $STARTUP_CMD"
  ok "démarrage au boot configuré"
else
  warn "pm2 startup n'a rien proposé — l'app n'est peut-être pas persistée au reboot"
fi

# ----- 8. Pare-feu (best-effort) ---------------------------------------------
if command -v ufw >/dev/null; then
  ufw allow 22/tcp   >/dev/null 2>&1 || true
  ufw allow 3000/tcp >/dev/null 2>&1 || true
  yes | ufw enable    >/dev/null 2>&1 || true
  ok "UFW : ports 22 + 3000 ouverts"
fi

# ----- 9. Récap final --------------------------------------------------------
echo
echo -e "${GRN}══════════════════════════════════════════════════════════════════${RST}"
echo -e "${GRN}  relayz est déployé.${RST}"
echo -e "${GRN}══════════════════════════════════════════════════════════════════${RST}"
echo
echo "  Dashboard : http://$(hostname -I | awk '{print $1}'):3000"
echo
echo -e "  ${YLW}ADMIN_TOKEN (à coller dans le dashboard, garde-le précieusement)${RST} :"
echo "    $ADMIN_TOKEN"
echo
echo "  Vérif rapide  : curl -s http://127.0.0.1:3000/api/health"
echo "  Logs app      : pm2 logs relayz"
echo "  Statut PM2    : pm2 ls"
echo "  Fichier .env  : $RELAYZ_DIR/.env  (chmod 600)"
echo
echo "  Mise à jour future :"
echo "    cd $RELAYZ_DIR && git pull && npm ci --omit=dev && pm2 restart relayz"
echo
