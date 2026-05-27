# relayz

SaaS multi-tenant qui connecte le WhatsApp personnel de revendeurs (sneakers, streetwear) à un bot de relance commerciale automatisée.

**Stack** : Node.js 20+ · Express · PostgreSQL 15+ avec Row Level Security · Baileys · Ollama (Produit 2) · PM2 · Tailscale.

**Tout tourne sur l'infra contrôlée par l'opérateur, aucune donnée client n'en sort.**

---

## Architecture

Refonte mai 2026 (audit sécurité, 281 sources) : passage d'un modèle multi-DB à un modèle **mono-DB + Row Level Security**. Détails complets dans [`CONTEXT.md`](./CONTEXT.md) et [`SECURITY.md`](./SECURITY.md).

- **Une seule base `relayz`** — toutes les tables métier portent une colonne `tenant_id UUID NOT NULL`.
- **RLS forcée** sur chaque table (`FORCE ROW LEVEL SECURITY`) avec policies `USING` + `WITH CHECK` sur `current_setting('app.current_tenant')::uuid`.
- **Deux rôles PostgreSQL** :
  - `relayz_owner` — propriétaire des tables, sert aux migrations.
  - `relayz_app` — runtime, `NOBYPASSRLS`. Impossible de désactiver RLS depuis le code applicatif.
- **Wrapper obligatoire `withTenant(tenantId, fn)`** : ouvre une transaction, `set_config('app.current_tenant', $1, true)` (portée locale à la transaction, reset auto), exécute le callback. Toute requête métier passe par là.
- **Une session Baileys par tenant** — `logger: 'silent'`, `printQRInTerminal: false`, version épinglée exacte.
- **Scheduler interne** : tick 15 s, traite la file `queue_envoi`, délais aléatoires 60–90 s entre messages, max 200/jour/compte.
- **PM2 `out_file: /dev/null`** + Winston comme unique logger persistant avec redaction PII automatique (numéros, JIDs, emails).

## Forfaits

| Forfait | Prix     | Inclus                                                                       |
| ------- | -------- | ---------------------------------------------------------------------------- |
| 1       | 300 €/m  | Connexion QR, import contacts, envoi étalé, rotation templates               |
| 2       | 500 €/m  | + Analyse IA locale des réponses (Ollama / Llama 3.1), tri chaud/froid       |

---

## Démarrage en local (dev)

### Prérequis

- Docker + Docker Compose
- Node.js 20+
- `openssl` pour générer le `ADMIN_TOKEN`

### Setup

```bash
# 1. Cloner et installer les deps
git clone <repo> relayz && cd relayz
npm install

# 2. Config
cp .env.example .env
# Édite .env — au minimum :
#   ADMIN_TOKEN  = openssl rand -base64 48
#   PG_ADMIN_PASSWORD / PG_APP_PASSWORD = passwords forts
# Les valeurs PG_* du .env doivent matcher celles passées à docker-compose.

# 3. Lancer PostgreSQL + Adminer
#    Le script docker/init/01-init-relayz.sh crée automatiquement :
#      - rôles relayz_owner et relayz_app (NOBYPASSRLS)
#      - base `relayz`
#      - schéma RLS depuis src/db/rls_schema.sql
docker compose up -d

# 4. (Optionnel) Démarrer Ollama pour développer le Produit 2
docker compose --profile ai up -d
docker exec -it relayz-ollama ollama pull llama3.1:8b

# 5. (Optionnel CLI) Provisionner un premier tenant
node src/db/createClientDb.js "Karim Sneakers" karim@example.fr 1

# 6. Lancer le serveur
npm start
# → Dashboard : http://localhost:3000
# → Adminer   : http://localhost:8080
#     Serveur=postgres  User=relayz_owner  DB=relayz
```

### Vérifier que RLS est bien actif

```bash
docker exec -it relayz-postgres psql -U relayz_owner -d relayz -c "
  SELECT relname, relrowsecurity, relforcerowsecurity
    FROM pg_class
   WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
   ORDER BY relname;
"
# Toutes les tables métier doivent avoir relrowsecurity=t ET relforcerowsecurity=t.

docker exec -it relayz-postgres psql -U relayz_owner -d relayz -c "
  SELECT rolname, rolbypassrls FROM pg_roles
   WHERE rolname IN ('relayz_app','relayz_owner');
"
# rolbypassrls doit être FALSE pour les deux rôles.
```

### Reset complet (dev)

```bash
docker compose down -v   # ⚠ supprime le volume relayz_pgdata
docker compose up -d     # le script d'init rejoue tout
```

---

## Dashboard

Servi par Express sur le même port (`/`). Stack vanilla HTML/CSS/JS, ES modules natifs, pas de framework.

- `/` — login token + liste tenants + création
- `/tenant.html?id=<uuid>` — détail tenant avec 4 onglets :
  - **Connexion WhatsApp** — QR à scanner + statut session, polling 5 s
  - **Contacts** — import copier-coller multi-formats, liste paginée
  - **Campagnes** — création multi-templates avec `{{prenom}}`, lancer/pause
  - **Stats** — envoyés/réponses du jour, répartition statuts, file d'attente

Le token est stocké en `localStorage` côté client, jamais envoyé à un tiers.

---

## API HTTP

Toutes les routes nécessitent `Authorization: Bearer <ADMIN_TOKEN>`. Comparaison serveur en temps constant (`crypto.timingSafeEqual`). Validation Zod sur tous les `POST`/`PATCH`. Rate-limit 300 req / 15 min / IP.

### Tenants (admin)

| Méthode | Route                 | Body / Notes                                    |
| ------- | --------------------- | ----------------------------------------------- |
| GET     | `/api/tenants`        | Liste tous les tenants                          |
| POST    | `/api/tenants`        | `{ nom, email, forfait: 1\|2, proxy_url? }`     |
| PATCH   | `/api/tenants/:id`    | `{ actif?, proxy_url? }`                        |

### Sessions WhatsApp (admin)

| Méthode | Route                              | Notes                            |
| ------- | ---------------------------------- | -------------------------------- |
| GET     | `/api/sessions`                    | Statut de toutes les sessions    |
| GET     | `/api/sessions/:tenantId/qr`       | `{ status, qr_data_url }`        |
| POST    | `/api/sessions/:tenantId/logout`   | Déconnecte la session            |

### Données tenant (admin + `tenantMiddleware` → RLS)

| Méthode | Route                                                       |
| ------- | ----------------------------------------------------------- |
| GET     | `/api/tenants/:tenantId/contacts`                           |
| POST    | `/api/tenants/:tenantId/contacts/import`                    |
| GET     | `/api/tenants/:tenantId/campagnes`                          |
| POST    | `/api/tenants/:tenantId/campagnes`                          |
| POST    | `/api/tenants/:tenantId/campagnes/:campagneId/lancer`       |
| POST    | `/api/tenants/:tenantId/campagnes/:campagneId/pause`        |
| GET     | `/api/tenants/:tenantId/campagnes/stats`                    |

### Health

| Méthode | Route          |
| ------- | -------------- |
| GET     | `/api/health`  |

---

## Contraintes anti-ban (configurables dans `.env`)

```
DAILY_MESSAGE_LIMIT=200
DELAY_MIN_SECONDS=60
DELAY_MAX_SECONDS=90
SEND_WINDOW_START_HOUR=9
SEND_WINDOW_END_HOUR=13
SCHEDULER_TICK_MS=15000
```

Chaque message passe par `microVary()` (`src/services/templateRotator.js`) → deux messages ne sont jamais strictement identiques. La file dépassant la fenêtre du jour est étalée au lendemain.

---

## Sécurité — points-clés

Voir [`SECURITY.md`](./SECURITY.md) pour le modèle de menace complet et la check-list de défense en profondeur.

- **RLS** mono-DB (cf. § Architecture).
- **Baileys épinglée exacte** dans `package.json`. Procédure d'audit obligatoire pour toute montée de version (réf. CVE-2026-48063 / GHSA-qvv5-jq5g-4cgg, audit appliqué le 27 mai 2026).
- **`crypto.timingSafeEqual`** pour comparer l'`ADMIN_TOKEN`.
- **Zod** sur tous les `POST`/`PATCH`/`PUT`.
- **Helmet** (CSP, HSTS, no-sniff, frameguard) + **express-rate-limit**.
- **Winston** avec redaction PII automatique (téléphones, JIDs, emails). PM2 `out_file: /dev/null`.
- **Tailscale `--shields-up`** + ACL tag-based + **iptables `DROP` par défaut** sur les machines de prod.
- **dnsmasq allowlist** : uniquement `*.whatsapp.com`, `*.whatsapp.net`, `*.tailscale.com`.
- **LUKS2 full-disk encryption** sur l'hôte de prod (TPM ou dropbear-initramfs).

---

## Production

Le `docker-compose.yml` est destiné au **dev local uniquement**. En prod :

- **PostgreSQL** : instance dédiée (managed ou VM derrière Tailscale), pas dans un conteneur partagé avec l'app. RLS appliquée via `psql -U relayz_owner -d relayz -f src/db/rls_schema.sql`.
- **Ollama** : VPS séparé. Atteint via Tailscale, jamais exposé.
- **App Node** : tournée sous PM2 (`pm2 start ecosystem.config.cjs`).
  - `out_file: /dev/null` (Winston seul logue sur disque).
  - `error_file: /var/log/relayz/pm2-error.log`.
  - `max_memory_restart: 512M`.
- **Logs** : Winston écrit dans `/var/log/relayz/`, rotation logrotate 7 jours, permissions `0640 root:relayz`.

---

## Structure du dépôt

```
relayz/
├── ecosystem.config.cjs              PM2 (out_file /dev/null)
├── index.js                          bootstrap Express + helmet + rate-limit
├── package.json                      Baileys épinglée exacte
├── docker-compose.yml                dev local : Postgres + Adminer + Ollama
├── docker/init/01-init-relayz.sh     bootstrap rôles + schéma RLS
├── CONTEXT.md                        architecture détaillée
├── INSTRUCTIONS.md                   règles dev non négociables
├── SECURITY.md                       modèle de menace + check-list
├── public/                           dashboard (HTML/CSS/JS vanilla)
│   ├── index.html                    liste tenants
│   ├── tenant.html                   page tenant avec 4 onglets
│   ├── css/styles.css
│   └── js/{api,app,tenant}.js
└── src/
    ├── config/database.js            pool unique + withTenant()
    ├── db/
    │   ├── rls_schema.sql            schéma + policies RLS
    │   └── createClientDb.js         provisionne un tenant (INSERT tenants)
    ├── middleware/
    │   ├── auth.js                   ADMIN_TOKEN via timingSafeEqual
    │   └── tenant.js                 req.db = (fn) => withTenant(...)
    ├── routes/
    │   ├── tenants.js
    │   ├── sessions.js
    │   ├── contacts.js
    │   └── campagnes.js              (+ /stats)
    ├── services/
    │   ├── messageSender.js          scheduler + envoi
    │   ├── contactImporter.js
    │   └── templateRotator.js
    ├── sessions/sessionManager.js    Baileys logger silent
    └── utils/
        ├── delays.js
        ├── logger.js                 Winston + redaction PII
        └── validate.js               helper Zod
```

---

## Produit 2 — Analyse IA des réponses (à venir)

1. Service `src/services/aiAnalyzer.js` : `POST http://<ollama-vps>:11434/api/generate` avec prompt extracteur JSON `{ interesse, produit, dispo, prix, chaleur }`.
2. Trigger : après chaque `INSERT INTO reponses`, enqueuer une analyse → `UPDATE reponses SET analyse_ia = ...`.
3. Dashboard : filtres "chaud / froid / meeting / produit X" sur les réponses, intégrés à l'onglet Stats.
