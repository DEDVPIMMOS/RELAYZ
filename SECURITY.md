# SECURITY.md — Modèle de menace et check-list relayz

Mis à jour suite à l'audit du 26 mai 2026 (281 sources).

---

## 1. Modèle de menace

### Actifs à protéger

| Actif | Sensibilité | Localisation |
|---|---|---|
| Contenu des conversations WhatsApp clients | Critique (RGPD, secret correspondance) | RAM Node, base `relayz`, jamais sur disque non chiffré |
| Credentials Baileys (`sessions_data/`) | Critique | Volume LUKS2 du Pi |
| `ADMIN_TOKEN` | Critique | `.env` (LUKS2), variable d'env PM2 |
| `tenant_id` mappings | Élevé | Base `relayz` table `tenants` |
| Numéros de téléphone clients & contacts | Élevé (PII RGPD) | Base `relayz`, logs redactés |
| Modèles Ollama + prompts | Moyen | VPS Ollama dédié |

### Adversaires considérés

1. **Attaquant externe Internet** → mitigé par Tailscale shields-up, iptables DROP, pas d'expose port.
2. **Tenant malveillant** (client légitime qui tente de lire d'autres tenants) → mitigé par RLS + `NOBYPASSRLS` + `withTenant` transaction-scoped.
3. **Compromission supply-chain npm** (cf. lotusbail déc 2025) → mitigé par version épinglée exacte + `package-lock.json` audité.
4. **Vol physique d'un Pi** → mitigé par LUKS2 + clé scellée TPM (ou dropbear remote unlock).
5. **Compromission VPS Ollama** → impact limité : pas de PII brute, prompts redactés avant envoi.
6. **Insider opérationnel** → audit log Winston, accès Tailscale taggé, journaux signés.

### Hors scope (assumé sécurisé)

- Sécurité interne PostgreSQL une fois RLS correctement configurée.
- Sécurité du protocole Signal sous Baileys (chiffrement end-to-end WhatsApp).
- Sécurité physique du VPS Ollama (chez OVH/Scaleway avec leur SLA).

---

## 2. Défense en profondeur

### Couche 1 — Réseau (Pi client)

- [x] **Tailscale `--shields-up`** : refuse tout entrant non-ACL.
- [x] **ACL Tailscale tag-based** : `tag:relayz-ops` → `tag:relayz-pi:22,9100` uniquement.
- [x] **iptables** : `INPUT/OUTPUT/FORWARD = DROP` par défaut.
- [x] Sortie autorisée : interface `tailscale0` + proxy SOCKS5 (4G/5G résidentiel).
- [x] **dnsmasq allowlist** : `*.whatsapp.com`, `*.whatsapp.net`, `*.tailscale.com`. Tout autre = NXDOMAIN.
- [x] Pas de SSH password — clés ed25519 uniquement, root login désactivé.

### Couche 2 — OS / disque

- [x] **LUKS2 full-disk encryption**. Argon2id KDF, 1 Gio mémoire.
- [x] Boot chiffré : `/boot` minimal + `cryptsetup` initramfs.
- [x] Déchiffrement : TPM-sealed key (préféré) sinon dropbear-initramfs (SSH initramfs sur Tailscale).
- [x] `noatime`, `nodev`, `nosuid` sur les montages non-root.
- [x] Updates auto sécurité (`unattended-upgrades`).

### Couche 3 — Application Node

- [x] Express `helmet` (CSP stricte, HSTS, no-sniff, frameguard DENY).
- [x] `express-rate-limit` sur `/api/*`.
- [x] **Zod** sur tous les `POST`/`PATCH`/`PUT`.
- [x] **`crypto.timingSafeEqual`** pour comparer l'`ADMIN_TOKEN`.
- [x] Pas de `eval`, `Function()`, `child_process` avec input utilisateur.
- [x] `JSON.parse` toujours sur input contrôlé (validé Zod en amont).

### Couche 4 — Base de données

- [x] **Une seule base `relayz`** (plus de multi-DB).
- [x] `tenant_id UUID NOT NULL` sur toutes les tables métier.
- [x] **`ROW LEVEL SECURITY ENABLED + FORCE`** sur chaque table tenant.
- [x] Policies `USING (tenant_id = current_setting('app.current_tenant')::uuid)` + `WITH CHECK (...)` identique.
- [x] Rôle applicatif `relayz_app` avec `NOBYPASSRLS`.
- [x] **Wrapper `withTenant`** : `BEGIN; SELECT set_config('app.current_tenant', $1, true); … COMMIT;`. Le `true` localise à la transaction.
- [x] Rôle DDL séparé (`relayz_owner`) utilisé uniquement pour les migrations, jamais par l'app runtime.

### Couche 5 — WhatsApp / Baileys

- [x] Version **exacte** dans `package.json` (pas de `^`/`~`).
- [x] `logger: { level: 'silent' }` — aucun contenu en log Baileys.
- [x] `printQRInTerminal: false`.
- [x] `sessions_data/` sur volume LUKS2, jamais sur cloud.
- [x] Délais aléatoires 60-90s entre messages (anti-ban).
- [x] Proxy SOCKS5 résidentiel par session.

### Couche 6 — Observabilité

- [x] **PM2 `out_file: '/dev/null'`**, `error_file: '/var/log/relayz/pm2-error.log'`.
- [x] **Winston** unique logger persistant + redaction PII (numéros, JIDs, emails).
- [x] Rotation `logrotate` : 7 jours, compression gzip, fichiers en `0640 root:relayz`.
- [x] Pas de log stdout en prod — `console.log` interdit côté serveur.

---

## 3. Procédure d'audit RLS

Après toute modification de schéma ou de policy :

```sql
-- 1. Lister les tables sans RLS forcée
SELECT relname FROM pg_class
WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
  AND (NOT relrowsecurity OR NOT relforcerowsecurity);
-- → doit retourner uniquement la table tenants (et éventuellement migrations)

-- 2. Vérifier le rôle applicatif
SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname = 'relayz_app';
-- → rolbypassrls doit être FALSE

-- 3. Tester l'isolation
SET ROLE relayz_app;
SELECT set_config('app.current_tenant', '<tenant-A-uuid>', false);
SELECT count(*) FROM contacts;  -- → uniquement les contacts de A
SELECT set_config('app.current_tenant', '<tenant-B-uuid>', false);
SELECT count(*) FROM contacts;  -- → uniquement les contacts de B
RESET ROLE;
```

---

## 4. Réponse à incident

### Compromission session WhatsApp suspectée

1. `await sock.logout()` immédiat (révoque les clés Signal côté WhatsApp).
2. `rm -rf sessions_data/<sessionId>` sur le Pi.
3. Forcer le client à rescanner un nouveau QR.
4. Audit Winston filtré par `sessionId` pour la fenêtre suspecte.

### Suspicion fuite cross-tenant

1. Bloquer le tenant suspect : `UPDATE tenants SET actif=false WHERE id=$1`.
2. Exporter le log Winston sur la fenêtre.
3. Rejouer `SELECT count(*) FROM <table> WHERE tenant_id <> current_setting('app.current_tenant')::uuid` sous `relayz_app` — doit retourner 0.
4. Si > 0 : RLS cassée, escalade immédiate, rollback du déploiement.

### Supply chain npm

1. Geler les déploiements (`pm2 stop` partout).
2. Diff `package-lock.json` vs version connue saine.
3. `npm audit --production` + `socket.dev` sur les paquets modifiés.
4. Rollback Git si suspect, sinon repin.

### Vol physique d'un Pi

1. Le LUKS2 protège les données au repos. Pas d'action urgente sur les données.
2. Révoquer le nœud Tailscale (`tailscale --logout` côté Pi impossible — révocation depuis l'admin Tailscale).
3. Révoquer la session WhatsApp depuis le téléphone du client (« Appareils liés → déconnecter »).
4. Réémettre un nouveau Pi avec credentials neufs.

---

## 5. Check-list pré-déploiement

- [ ] `npm audit` clean.
- [ ] `package-lock.json` commit.
- [ ] `rls_schema.sql` appliqué et procédure d'audit RLS pass.
- [ ] `ADMIN_TOKEN` rotaté (≥ 32 octets aléatoires).
- [ ] PM2 `out_file: /dev/null` vérifié (`pm2 show relayz | grep out_file`).
- [ ] Winston redaction testée avec un faux numéro + JID.
- [ ] iptables policy DROP vérifié (`iptables -L -n`).
- [ ] Tailscale shields-up actif (`tailscale status --json | jq .Self.ShieldsUp`).
- [ ] dnsmasq allowlist active (`dig google.com @127.0.0.1` → NXDOMAIN).
- [ ] LUKS2 status vérifié (`cryptsetup status root`).
