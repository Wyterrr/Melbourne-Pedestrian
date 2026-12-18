# Melbourne Pedestrian — Trafic piétonnier 3D & Analytics

Visualisation 3D et analytique des flux piétons horaires pour **Melbourne**, **Lyon** et **Toulouse**, propulsée par **Next.js 16**, **MapLibre GL**, **Three.js** et **PostgreSQL 17**.

> **Démo en ligne :** [pedestrian-data.simonpb.fr](https://pedestrian-data.simonpb.fr)

---

## Fonctionnalités

- **Carte 3D interactive (`/`)** :
  - Bâtiments 3D extrudés depuis OpenFreeMap (décodage PBF en **Web Worker** + cache navigateur) et arbres urbains.
  - **Piétons 3D animés** sur les trottoirs dont la densité reflète les comptages réels heure par heure.
  - **Éclairage solaire astronomique** (position du soleil selon la date/heure/fuseau, ombres portées, reflets et thème sombre automatique la nuit).
  - **Sol Plan / Satellite** (imagerie Esri World Imagery bornée à la ville).
  - **Qualité 3D (`Auto` / `Haute` / `Éco`)** : adaptation automatique des ombres, géométries et densité de piétons.
  - **Limites 10 km & Vue planète** : bascule instantanée entre **Melbourne**, **Lyon** et **Toulouse**.
- **Carte analytique (`/analytics`)** :
  - Modes *Intensité*, *Évolution vs 2019*, *Profil diurne*, *Flux directionnels*, *Vie nocturne* et *Pendulaires*.
  - Fiche détaillée par capteur (historique annuel, saisonnalité, heatmap hebdomadaire, répartition directionnelle).

---

## Démarrage rapide (local)

### Prérequis

- **Docker** & **Docker Compose** (`docker compose version`)
- **Node.js >= 20** & **npm**
- **Python 3**, **curl**, **unzip**, **make**

### Installation en une commande

```bash
git clone https://github.com/Wyterrr/Melbourne-Pedestrian.git
cd Melbourne-Pedestrian
make init
```

`make init` (via [`scripts/init.sh`](./scripts/init.sh)) configure `.env.local`, installe `node_modules`, démarre PostgreSQL 17 dans Docker, applique les schémas SQL et importe **tout l'historique disponible** (Melbourne, Lyon et Toulouse).

> **Démarrage rapide sans Melbourne** *(quelques secondes au lieu de plusieurs minutes)* :
> ```bash
> make init-fast
> ```
> Vous pourrez importer Melbourne plus tard avec `make data-melbourne`.

> **Port `5432` déjà utilisé ?** Changez `POSTGRES_PORT=5433` et le port dans `DATABASE_URL` dans `.env.local` avant de lancer `make init`.

### Lancer l'application

```bash
make db-status   # Vérifier les données chargées par ville
make dev         # Démarrer Next.js -> http://localhost:3000
```

Ou lancer toute la stack (app + base) via Docker Compose :

```bash
docker compose up --build
```

---

## Sources de données

| Ville | Source | Plage disponible | Capteurs | Commande d'import |
| :--- | :--- | :--- | :---: | :--- |
| **Melbourne** | [City of Melbourne Open Data](https://data.melbourne.vic.gov.au) | `2009-05-01` → `2026-12-12` | 134 | `make data-melbourne` |
| **Lyon** | [DataGrandLyon](https://data.grandlyon.com) *(Schéma national)* | `2023-04-06` → aujourd'hui | 104 | `make data-lyon` |
| **Toulouse** | [Toulouse Métropole](https://data.toulouse-metropole.fr) *(2024–2025)* | `2024-08-13` → `2026-01-01` | 30 | `make data-toulouse` |

*Pour les détails du pipeline ETL (normalisation, validation, cron quotidien), voir [`scripts/etl/README.md`](./scripts/etl/README.md).*

---

## Commandes `make`

| Commande | Description |
| :--- | :--- |
| `make init` | Initialisation complète (`.env.local`, `npm install`, DB, toutes les villes) |
| `make init-fast` | Initialisation rapide sans Melbourne (Lyon & Toulouse sur 14 jours) |
| `make data-all` | Télécharge et importe tout l'historique (Melbourne + Lyon + Toulouse) |
| `make data-fr` | Extrait et charge Lyon + Toulouse (`DAYS=all` par défaut, ou `DAYS=30`) |
| `make db-up` / `db-down` | Démarre / arrête PostgreSQL Docker (conserve les données) |
| `make db-status` | Affiche capteurs, volume et plage de dates par ville |
| `make db-psql` | Ouvre un shell `psql` dans le conteneur PostgreSQL |
| `make db-reset` | Supprime le volume PostgreSQL et réinitialise une base vierge |
| `make dev` / `build` / `lint` | Lance Next.js en dev, build production ou ESLint |
| `make etl-test` | Lance les tests unitaires Python du pipeline ETL |

---

## Stack & Structure

- **Frontend** : Next.js 16 (App Router, Turbopack), React 19, TypeScript, Tailwind CSS v4, MapLibre GL, Three.js
- **Backend & DB** : Route Handlers Next.js (`pg`) avec cache LRU/TTL, PostgreSQL 17 & vues matérialisées (`db/init/`)
- **ETL** : Python 3 + Bash (`scripts/etl/`)

```text
Melbourne-Pedestrian/
├── db/init/                # Schémas SQL, vues matérialisées analytiques & métadonnées ETL
├── scripts/
│   ├── init.sh             # Initialisation complète
│   ├── download-data.sh    # Téléchargement des CSV Melbourne
│   ├── import-data.sh      # Import massif COPY Melbourne
│   └── etl/                # Pipeline ETL Lyon & Toulouse (backfill-fr.sh, national_schema.py…)
├── src/
│   ├── app/                # Pages (/, /analytics) & routes API (/api/*)
│   ├── components/         # Cartes 3D/Analytics, contrôles, graphiques SVG
│   └── lib/                # Couches Three.js, Web Worker PBF, caches, requêtes SQL
├── Makefile                # Raccourcis init, DB, ETL et dev
└── docker-compose.yml      # PostgreSQL 17 + Next.js
```

---

## Workflow Git

1. Partir de `main` à jour : `git checkout main && git pull origin main`
2. Créer une branche dédiée : `git checkout -b feat/ma-fonctionnalite`
3. Vérifier avant de pousser : `npx tsc --noEmit && make lint`
4. Ouvrir une Pull Request vers `main`.
