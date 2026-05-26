# INSTRUCTIONS.md — Règles de développement relayz

Document de référence pour tout contributeur (humain ou agent IA) qui touche au code. Les règles sont **non négociables** : elles découlent de l'audit sécurité de mai 2026 et toute violation est un bug bloquant.

---

## 1. Accès base de données

### Règle d'or

> **Toute requête sur une table portant `tenant_id` DOIT passer par `withTenant(tenantId, fn)`.**

```js
// ✅ Correct
await withTenant(req.tenantId, async (client) => {
  const { rows } = await client.query('SELECT * FROM contacts WHERE statut = $1', ['nouveau']);
  return rows;
});

// ❌ Interdit — pas de tenant_id positionné, RLS bloquera (et c'est tant mieux)
const { rows } = await pool.query('SELECT * FROM contacts');
```

- `withTenant` ouvre une transaction, exécute `set_config('app.current_tenant', $1, true)` puis appelle le callback.
- Le `true` final rend la config **locale à la transaction** : reset automatique au COMMIT/ROLLBACK, impossible de fuiter sur le pool.
- Le rôle PostgreSQL `relayz_app` est `NOBYPASSRLS` : même un bug dans `withTenant` ne permettrait pas de voir d'autres tenants.

### Middleware Express

Toute route authentifiée passe par `tenantMiddleware` (`src/middleware/tenant.js`) qui expose :

```js
req.tenantId           // UUID du tenant
req.db = (fn) => withTenant(req.tenantId, fn)
```

Dans les handlers, on utilise **uniquement** `req.db(...)`. Jamais `masterPool.query(...)` ni `pool.query(...)`.

### Pool admin

Le pool « admin » (`adminPool`) sert exclusivement aux opérations qui touchent la table `tenants` elle-même (création de client, listing global). Il ne donne **pas** accès aux tables métier.

---

## 2. WhatsApp / Baileys

- **Version épinglée exacte** dans `package.json`. Toute mise à jour doit :
  1. Lire les release notes Baileys + diff Git.
  2. Vérifier le commit sur `socket.dev` / `npm-audit`.
  3. Passer en staging 24h avant prod.
- **Logger niveau `silent` obligatoire** : `logger: P({ level: 'silent' })`.
- **`printQRInTerminal: false`** : le QR est servi en data URL au navigateur du client uniquement.
- **Aucun `console.log` de contenu de message, JID, ou numéro** dans le code.

---

## 3. Logs

- **PM2** : `out_file: '/dev/null'`, `error_file: '/var/log/relayz/pm2-error.log'`.
- **Winston** est le seul logger persistant. Il redacte automatiquement :
  - Numéros de téléphone (regex E.164 et formats libres).
  - JIDs WhatsApp (`*@s.whatsapp.net`, `*@g.us`, `*@lid`).
  - Emails.
- Importer le logger depuis `src/utils/logger.js`, jamais réinstancier Winston ailleurs.
- Niveau par défaut en prod : `info`. En cas de debug ponctuel : `LOG_LEVEL=debug` et **rotation forcée** après l'incident.

---

## 4. Validation entrée HTTP

- Toute route `POST`, `PATCH`, `PUT` valide `req.body` avec un schéma **Zod**.
- En cas d'invalide → `res.status(400).json({ error: 'validation', issues: parsed.error.flatten() })`.
- Pour les params/query, validation Zod aussi si la valeur sert à une requête SQL ou un envoi WhatsApp.

---

## 5. Authentification admin

- Comparaison du token **uniquement** via `crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))`.
- Buffers doivent avoir la même longueur — sinon refuser sans comparer (early return).
- Jamais de `===` sur des secrets.

---

## 6. Réseau

- Les Raspberry Pi clients tournent en `iptables -P OUTPUT DROP`. Toute nouvelle dépendance réseau côté Pi doit :
  1. Être validée par une règle dnsmasq allowlist explicite.
  2. Passer par le proxy SOCKS5 client ou Tailscale.
- Tailscale en `--shields-up`. Aucun port ouvert sans entrée ACL correspondante.

---

## 7. Style code

- Français pour les commentaires, identifiants métier, messages d'erreur utilisateur.
- ESM partout (`type: "module"`).
- Pas de `any` implicite (le JSDoc `@param` typé est attendu sur les exports publics).
- Pas de TODO. Si une fonctionnalité n'est pas prête, elle n'est pas mergée.

---

## 8. Tests obligatoires avant merge

- Lint + format pass.
- Test d'isolation tenant : depuis le tenant A, tenter de lire/écrire les données du tenant B → doit échouer en 0 row.
- Test Zod : payload invalide → 400.
- Test auth : token vide / faux / mal formé → 401 en temps constant.

---

## 9. Ce qu'on ne fait JAMAIS

- ❌ `pool.query()` direct sur une table avec `tenant_id`.
- ❌ `SET app.current_tenant` hors transaction.
- ❌ `console.log(message.content)`, `console.log(jid)`, `console.log(numero)`.
- ❌ Mise à jour mineure de Baileys sans audit.
- ❌ Désactivation temporaire de RLS « pour debug » sur un environnement avec données réelles.
- ❌ Commit de `.env`, `sessions_data/`, ou fichier contenant un secret.
