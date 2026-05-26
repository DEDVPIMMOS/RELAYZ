# CONTEXT.md — Architecture relayz (révisée mai 2026)

## Identité du projet

**Nom :** relayz (anciennement warelay).
**Nature :** SaaS multi-tenant de relances WhatsApp pour revendeurs sneakers/streetwear.
**Stack :** Node.js 20+, Express, PostgreSQL 15+ (RLS), Baileys (WhatsApp Web), Ollama (LLM local, VPS dédié), PM2, Tailscale, Raspberry Pi (LUKS2).

---

## Changement d'architecture majeur — mai 2026

Suite à l'audit de sécurité (281 sources, mai 2026), l'isolation par base PostgreSQL dédiée à chaque client a été **abandonnée** au profit d'un modèle **mono-base + Row Level Security**.

### Pourquoi ce changement

L'ancien modèle (une base `warelay_client_<id>` par tenant) reposait sur un pool de connexions partagé par instance Node. Le pattern `SET app.current_tenant = '<id>'` exécuté hors transaction **persiste sur la connexion** après son retour au pool. Une requête servant le tenant B pouvait donc hériter du `current_tenant` du tenant A → fuite cross-tenant silencieuse, non détectable par les ACL applicatives.

### Le nouveau modèle

- **Une seule base PostgreSQL : `relayz`.**
- Toutes les tables métier portent une colonne `tenant_id UUID NOT NULL`.
- **Row Level Security** activée sur chaque table avec `FORCE ROW LEVEL SECURITY` (impose les policies même au propriétaire de la table).
- Policies basées sur `current_setting('app.current_tenant')::uuid`.
- L'application se connecte avec le rôle `relayz_app` qui possède `NOBYPASSRLS` — aucun moyen de désactiver RLS depuis le code applicatif.
- Le `tenant_id` est positionné **par transaction** via `set_config('app.current_tenant', $1, true)` (le paramètre `true` rend la valeur locale à la transaction → reset automatique au COMMIT/ROLLBACK).
- Wrapper obligatoire : `withTenant(tenantId, async (client) => { ... })`. Toute requête métier passe par lui. **`pool.query()` direct est interdit** sur les tables tenant.

### Conséquences code

- `src/db/rls_schema.sql` remplace `master_schema.sql` + `client_schema.sql`.
- `src/db/createClientDb.js` devient un simple `INSERT INTO tenants` (plus de `CREATE DATABASE`).
- `src/config/database.js` n'expose plus qu'un seul pool + la fonction `withTenant()`.
- Un middleware Express (`src/middleware/tenant.js`) injecte `req.db = (fn) => withTenant(tenantId, fn)` sur chaque requête authentifiée.

---

## Autres décisions d'architecture (audit mai 2026)

### Supply chain Baileys

- **Version exacte épinglée** dans `package.json` (pas de `^`, pas de `~`).
  Raison : attaque supply-chain `lotusbail` détectée décembre 2025 (package typosquatting + version mineure malveillante publiée sous un mainteneur compromis).
- Vérification de l'intégrité via `package-lock.json` commit + audit régulier (`npm audit`, `socket.dev`).

### Confidentialité des logs

- **Baileys logger : niveau `silent`.** Aucun log de contenu WhatsApp, JID, ou métadonnée de message ne quitte le processus.
- **PM2 `out_file: '/dev/null'`** — PM2 n'écrit aucun stdout sur disque.
- **Winston** est le seul logger persistant, avec redaction PII automatique (numéros, JIDs, emails) avant écriture.
- `printQRInTerminal: false` (le QR n'est servi qu'en data URL chiffrée TLS au navigateur du client).

### IA locale centralisée

- **Ollama tourne sur un VPS dédié**, pas sur chaque Raspberry Pi client.
  Raison : économie CPU/mémoire côté Pi, mises à jour de modèles centralisées, ACL réseau plus simple.
- Accès via Tailscale, jamais exposé en clair.

### Réseau (Raspberry Pi client)

- **Tailscale `--shields-up`** : refuse toute connexion entrante non explicitement autorisée par ACL tag-based.
- ACL Tailscale stricte : tags `tag:relayz-pi`, `tag:relayz-ops`. Maintenance autorisée uniquement de `tag:relayz-ops` vers `tag:relayz-pi:22,9100`.
- **iptables : politique DROP par défaut** sur INPUT, OUTPUT, FORWARD.
- **Sortie uniquement** via proxy SOCKS5 (mobile 4G/5G résidentiel par client) + interface Tailscale.
- **DNS verrouillé via dnsmasq allowlist :** uniquement `*.whatsapp.com`, `*.whatsapp.net`, `*.tailscale.com`. Tout autre lookup → NXDOMAIN.

### Chiffrement disque

- **LUKS2 full-disk encryption** sur chaque Raspberry Pi, déchiffrement au boot via clé scellée TPM (ou passphrase distante via dropbear-initramfs si pas de TPM).
- Les credentials Baileys (`sessions_data/`), les logs Winston et la base PostgreSQL résident sur le volume chiffré.

### Sécurité applicative

- **Zod** valide toutes les routes `POST`/`PATCH`/`PUT`. Schemas par route, rejet immédiat (400) si invalide.
- **`crypto.timingSafeEqual`** pour comparer l'`ADMIN_TOKEN` (constant-time, immunisé aux attaques timing).
- Express rate-limit + helmet (CSP stricte, no-sniff, frameguard).

---

## Hiérarchie des fichiers (révisée)

```
relayz/
├── ecosystem.config.cjs            # PM2 (out_file /dev/null)
├── index.js                        # bootstrap Express
├── package.json                    # Baileys épinglé exact
├── src/
│   ├── config/database.js          # pool unique + withTenant()
│   ├── db/
│   │   ├── rls_schema.sql          # tenants + tables métier + policies RLS
│   │   └── createClientDb.js       # provisionne un tenant (INSERT tenants)
│   ├── middleware/
│   │   ├── auth.js                 # ADMIN_TOKEN via timingSafeEqual
│   │   └── tenant.js               # req.db = (fn) => withTenant(...)
│   ├── routes/                     # validation Zod par route
│   ├── services/
│   ├── sessions/sessionManager.js  # Baileys logger silent
│   └── utils/
│       ├── delays.js
│       └── logger.js               # Winston + redaction PII
└── SECURITY.md                     # check-list audit
```

---

## Glossaire

- **tenant** = client final (revendeur sneakers). Identifié par UUID en base, par session WhatsApp côté Baileys.
- **session** = instance Baileys liée à un numéro WhatsApp. 1 tenant ↔ 1 session.
- **withTenant** = wrapper transaction-scoped qui positionne `app.current_tenant` pour la durée de la transaction. Seule porte d'entrée vers les données tenant.
