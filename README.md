# Warelay

SaaS multi-tenant qui connecte le WhatsApp personnel de revendeurs (sneakers, streetwear) à un bot de relance commerciale automatisée.

**Stack** : Node.js + Express + PostgreSQL + Baileys (WhatsApp non-officiel) + Ollama (Produit 2).

**Tout tourne sur le VPS, aucune donnée client n'en sort.**

---

## Architecture

- **1 master DB** (`warelay_master`) : index des clients.
- **1 DB par client** (`warelay_client_<id>`) : contacts, campagnes, messages, réponses. Isolation totale.
- **1 session Baileys par client**, chacune dans son propre dossier `sessions_data/session_<id>/`. Un ban n'affecte aucune autre.
- **1 proxy résidentiel par session** (optionnel mais recommandé en prod).
- **Scheduler interne** : tick toutes les 15 s, vide la file `queue_envoi`, respecte les délais 60–90 s aléatoires entre messages, max 200/jour/compte.

## Forfaits

| Forfait | Prix    | Inclus                                                                    |
| ------- | ------- | ------------------------------------------------------------------------- |
| 1       | 300 €/m | Connexion QR, import contacts, envoi étalé matinée, rotation templates    |
| 2       | 500 €/m | + Analyse IA locale des réponses (Ollama / Llama 3.1), tri chaud/froid     |

## Démarrage en local (Docker)

```bash
# 1. Lancer Postgres + Ollama + Adminer
docker compose up -d

# 2. Config
cp .env.example .env       # ADMIN_TOKEN à changer ; les valeurs PG_* matchent docker-compose

# 3. Installer les deps Node
npm install

# 4. Initialiser la master DB
npm run db:init

# 5. (Optionnel CLI) Créer un premier client
npm run db:create-client -- "Karim Sneakers" karim@x.fr 1

# 6. Lancer le serveur
npm start
# → Dashboard : http://localhost:3000
# → Adminer (inspecter les DB) : http://localhost:8080
#   serveur=postgres  user=warelay  pwd=changeme  db=warelay_master
```

### Produit 2 — tirer le modèle Ollama (une fois)

```bash
docker exec -it warelay-ollama ollama pull llama3.1:8b
```

Sur le dashboard : colle ton `ADMIN_TOKEN`, crée un client, scanne le QR avec WhatsApp (Réglages → Appareils liés), importe tes contacts, crée une campagne, lance-la.

## Endpoints API (header `Authorization: Bearer <ADMIN_TOKEN>`)

- `GET  /api/clients` · `POST /api/clients` · `PATCH /api/clients/:id`
- `GET  /api/sessions` · `GET /api/sessions/:clientId/qr` · `POST /api/sessions/:clientId/logout`
- `GET  /api/:clientId/contacts` · `POST /api/:clientId/contacts/import` (body `{ raw: "Prénom 06..." }`)
- `GET  /api/:clientId/campagnes` · `POST /api/:clientId/campagnes` (body `{ nom, templates: [...] }`)
- `POST /api/:clientId/campagnes/:id/lancer` · `POST /api/:clientId/campagnes/:id/pause`
- `GET  /api/:clientId/stats`

## Contraintes anti-ban (codées dans `.env`)

```
DAILY_MESSAGE_LIMIT=200
DELAY_MIN_SECONDS=60
DELAY_MAX_SECONDS=90
SEND_WINDOW_START_HOUR=9
SEND_WINDOW_END_HOUR=13
```

Chaque message passe par `microVary()` (templateRotator.js) → pas deux strictement identiques. La file dépassant la fenêtre du jour est étalée au lendemain matin.

## Schéma

- `src/db/master_schema.sql` — table `clients`.
- `src/db/client_schema.sql` — `contacts`, `campagnes`, `messages_envoyes`, `reponses`, `queue_envoi` (par client).

## Prochaines étapes (Produit 2)

1. Service `src/services/aiAnalyzer.js` : POST sur `http://localhost:11434/api/generate` (Ollama) avec prompt extracteur JSON `{ interesse, produit, dispo, prix, chaleur }`.
2. Trigger : à chaque insert dans `reponses`, enqueue une analyse → `UPDATE reponses SET analyse_ia = ...`.
3. Dashboard : filtres "chaud / froid / meeting / produit X" sur les réponses.
