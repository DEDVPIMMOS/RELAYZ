# Déploiement relayz — du VPS nu au dashboard

Cible : **Ubuntu 22.04 LTS** (VPS x86_64) **ou Raspberry Pi 4/5** (Pi OS 64-bit / Ubuntu Server arm64). 2 Go de RAM minimum, 4 Go recommandé.

À la fin, tu auras :
- PostgreSQL 16 avec base `relayz` + RLS + 2 rôles (`relayz_owner`, `relayz_app`)
- Node.js 20 + l'app sous PM2, démarrée au boot
- Dashboard accessible sur `http://<ip>:3000`
- Logs persistants dans `/var/log/relayz` (rotation auto)

---

## TL;DR — une seule commande

Sur un VPS fraîchement provisionné, en root :

```bash
apt-get update && apt-get install -y git
git clone https://github.com/DEDVPIMMOS/RELAYZ.git /opt/relayz
cd /opt/relayz && bash scripts/setup.sh
```

Le script est **idempotent** : tu peux le relancer après une modif sans rien casser. Il imprime à la fin le `ADMIN_TOKEN` à coller dans le dashboard.

---

## Déploiement manuel (étape par étape)

À utiliser pour comprendre ce qui se passe ou dépanner. Toutes les commandes en `root` (ou `sudo`).

### 1. Système

```bash
apt-get update && apt-get upgrade -y
apt-get install -y git curl ca-certificates gnupg build-essential python3 ufw
```

### 2. Node.js 20 (LTS)

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt-get install -y nodejs
node -v   # doit afficher v20.x
```

> Sur RPi, NodeSource fournit aussi des binaires arm64 — `dpkg --print-architecture` doit donner `arm64`.

### 3. PostgreSQL 16

```bash
install -d /usr/share/postgresql-common/pgdg
curl -fsSLo /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
  https://www.postgresql.org/media/keys/ACCC4CF8.asc
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] \
  https://apt.postgresql.org/pub/repos/apt $(. /etc/os-release && echo $VERSION_CODENAME)-pgdg main" \
  > /etc/apt/sources.list.d/pgdg.list
apt-get update && apt-get install -y postgresql-16
systemctl enable --now postgresql
```

### 4. Rôles + base + schéma RLS

Génère des mots de passe (à garder dans un gestionnaire) :

```bash
PG_APP_PASSWORD=$(openssl rand -base64 32 | tr -d '/+=' | head -c 32)
PG_ADMIN_PASSWORD=$(openssl rand -base64 32 | tr -d '/+=' | head -c 32)
echo "APP=$PG_APP_PASSWORD"
echo "OWNER=$PG_ADMIN_PASSWORD"
```

Crée les rôles + la base (sous le superuser `postgres`) :

```bash
sudo -u postgres psql -v ON_ERROR_STOP=1 <<SQL
CREATE ROLE relayz_owner LOGIN PASSWORD '${PG_ADMIN_PASSWORD}' NOBYPASSRLS CREATEDB;
CREATE ROLE relayz_app   LOGIN PASSWORD '${PG_APP_PASSWORD}'   NOBYPASSRLS;
CREATE DATABASE relayz OWNER relayz_owner;
GRANT CONNECT ON DATABASE relayz TO relayz_app;
SQL
```

Applique le schéma sous `relayz_owner` :

```bash
PGPASSWORD="$PG_ADMIN_PASSWORD" psql -h 127.0.0.1 -U relayz_owner -d relayz \
  -f /opt/relayz/src/db/rls_schema.sql
```

Sanity check (RLS doit être `t` `t` sur les 5 tables, `rolbypassrls = f`) :

```bash
PGPASSWORD="$PG_ADMIN_PASSWORD" psql -h 127.0.0.1 -U relayz_owner -d relayz <<'SQL'
SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
 WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
   AND relname IN ('contacts','campagnes','messages_envoyes','reponses','queue_envoi');
SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname IN ('relayz_app','relayz_owner');
SQL
```

### 5. Code + dépendances

```bash
git clone https://github.com/DEDVPIMMOS/RELAYZ.git /opt/relayz
cd /opt/relayz
npm ci --omit=dev          # pas de devDeps (jest, supertest) en prod
```

### 6. Configuration

```bash
cp .env.example .env
ADMIN_TOKEN=$(openssl rand -base64 48 | tr -d '\n')
# Édite .env pour remplir : PG_APP_PASSWORD, PG_ADMIN_PASSWORD, ADMIN_TOKEN, NODE_ENV=production
nano .env
chmod 600 .env             # le token et les mots de passe DB sont dedans
```

Variables critiques :
- `NODE_ENV=production`
- `PG_APP_PASSWORD` / `PG_ADMIN_PASSWORD` (étape 4)
- `ADMIN_TOKEN` (≥ 32 octets aléatoires)
- `SESSIONS_DIR=/opt/relayz/sessions_data` (par défaut)
- Fenêtre d'envoi : `SEND_WINDOW_START_HOUR` / `SEND_WINDOW_END_HOUR` lus en heure locale serveur → règle le fuseau : `timedatectl set-timezone Europe/Paris`.

### 7. Logs + sessions

```bash
install -d -m 750 -o "$USER" /var/log/relayz
install -d -m 700 /opt/relayz/sessions_data
```

Rotation (Winston gère déjà 7×20 Mio, mais logrotate en complément pour pm2-error.log) :

```bash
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
```

### 8. PM2 + démarrage au boot

```bash
npm install -g pm2
cd /opt/relayz
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup systemd -u root --hp /root   # imprime une commande → exécute-la
```

Vérifie :

```bash
pm2 ls                                                 # status: online
pm2 logs relayz --lines 30                             # plus de stack au démarrage
curl -s http://127.0.0.1:3000/api/health               # {"ok":true,...}
```

### 9. Pare-feu (optionnel mais recommandé)

```bash
ufw allow 22/tcp
ufw allow 3000/tcp     # ou skip si tu mets l'app derrière Tailscale uniquement
ufw --force enable
```

> **Recommandé** : Tailscale + bind sur 127.0.0.1 plutôt qu'exposer 3000 publiquement. Mets `app.listen(PORT, '127.0.0.1', ...)` dans `index.js` si tu pars sur ce modèle.

### 10. Accès dashboard

Depuis ton poste :

```
http://<ip-du-vps>:3000
```

Le dashboard demande l'`ADMIN_TOKEN` (étape 6).

---

## Mise à jour

```bash
cd /opt/relayz
git fetch origin && git reset --hard origin/main
npm ci --omit=dev
pm2 restart relayz
```

Le scheduler reprend automatiquement la `queue_envoi` (persistée) après redémarrage.

---

## Tests (sur le VPS, avec la vraie DB)

```bash
cd /opt/relayz
npm install                                       # installe aussi devDeps (jest, supertest)
RUN_DB_TESTS=1 \
PG_APP_USER=relayz_app PG_APP_PASSWORD=… \
PG_ADMIN_USER=relayz_owner PG_ADMIN_PASSWORD=… \
PG_DATABASE=relayz \
ADMIN_TOKEN=test-only \
npm run test:db
```

Devrait passer 53/53 (42 unitaires + 11 d'intégration RLS/routes).

---

## Dépannage rapide

| Symptôme | Cause probable / fix |
|---|---|
| `pm2 logs` → `ECONNREFUSED 127.0.0.1:5432` | Postgres pas démarré : `systemctl status postgresql` |
| `pg_hba.conf` rejette `relayz_app` | Méthode `peer` au lieu de `scram-sha-256`. Édite `/etc/postgresql/16/main/pg_hba.conf`, mets `host relayz relayz_app 127.0.0.1/32 scram-sha-256`, `systemctl reload postgresql` |
| Dashboard → "unauthorized" | `ADMIN_TOKEN` du `.env` ≠ celui collé. Re-vérifie sans espace en fin |
| Aucun QR ne s'affiche | Sessions_data manquant ou permissions. `chmod 700 sessions_data && pm2 restart relayz` |
| Le navigateur force HTTPS sur les assets JS | HSTS mis en cache par une visite précédente. Purge : `chrome://net-internals/#hsts` |
| RPi : npm install échoue sur `sodium-native` | `apt-get install -y libsodium-dev` puis `npm rebuild` |

---

## Architecture résumée

```
[Internet] → :3000 → Express (helmet + rate-limit) → routes
                                                     ├─ /api/tenants    (adminPool, RLS off)
                                                     ├─ /api/sessions   (registre Baileys + adminPool)
                                                     └─ /api/tenants/:id/…  → tenantMiddleware → req.db()
                                                                              └─ withTenant() → relayz_app (NOBYPASSRLS)
                                                                                  └─ PostgreSQL avec RLS forcée

[Scheduler interne] Promise.allSettled(tenants) → processTenant → sleep 60-90s → sendText (Baileys)
       garde-fou fenêtre 9h-13h + limite 200/jour + arrêt si fenêtre se ferme
```
