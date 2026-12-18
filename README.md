# Melbourne Pedestrian — Analyse du trafic piétonnier (Multi-villes)

Application **Next.js** dédiée à l'analyse et à la visualisation 3D/analytique des données horaires de comptage piéton pour **Melbourne**, **Lyon** et **Toulouse** (avec pipeline ETL quotidien au format *Schéma national des mobilités*).

---

## 1. Présentation du projet

Ce dépôt permet d'explorer, agréger et visualiser les flux piétons mesurés par les réseaux de capteurs urbains :
- **Carte 3D interactive** (`/`) : bâtiments extrudés, stickmen animés par flux réel, position solaire astronomique réelle avec ombres portées et bascule automatique en **thème sombre la nuit**.
- **Carte analytique** (`/analytics`) : heatmap, séries temporelles, classements des capteurs et comparaison par typologie.
- **Multi-villes** : sélecteur intégré pour basculer entre **Melbourne** (données historiques depuis 2009), **Lyon** et **Toulouse**.
- **Tutoriel facultatif** : une invitation discrète à la première visite de chaque page propose une visite guidée de ses outils (carte 3D, carte analytique ou rapport), avec le choix de la lancer ou de passer. L’invitation ne s’affiche qu’une fois par page dans le navigateur, même si vous changez de ville. Le bouton **Tuto**, dans la navigation du bas, permet de relancer le guide à tout moment ; chaque étape peut être quittée avec **Quitter le tuto** ou **Échap**.

---

## 2. Stack technique

- **Framework** : [Next.js 16](https://nextjs.org/) (App Router, `src/`)
- **UI & Langage** : React 19, TypeScript
- **Styles** : Tailwind CSS v4
- **Base de données** : PostgreSQL 17 (`postgres:17-alpine`)
- **Conteneurisation** : Docker & Docker Compose
- **Qualité de code** : ESLint (`eslint-config-next`)
- **Runtime & Gestionnaire de paquets** : Node.js (LTS / >= 20) & `npm`

---

## 3. Source des données & API

### Portail & Spécification

- **Portail** : City of Melbourne Open Data (`https://data.melbourne.vic.gov.au`)
- **Moteur d'API** : Huwise / Opendatasoft Explore API **v2.1**
- **Documentation OpenAPI locale** : la spécification complète de l'API Explore v2.1 est disponible dans [`openapi.json`](./openapi.json) à la racine du projet.

### Jeu de données principal

- **Dataset ID** : `pedestrian-counting-system-monthly-counts-per-hour`
- **Volume** : ~1,63 million d'enregistrements horaires depuis 2009 (mis à jour mensuellement)
- **Endpoint de base** :

```http
GET https://data.melbourne.vic.gov.au/api/explore/v2.1/catalog/datasets/pedestrian-counting-system-monthly-counts-per-hour/records?limit=20
```

### Authentification

Le jeu de données est accessible publiquement sans clé pour des tests ponctuels, mais l'utilisation d'une clé API est recommandée pour bénéficier de quotas étendus.

> **Sécurité :** Passez la clé API uniquement **côté serveur** (Server Components ou Route Handlers Next.js) via l'en-tête HTTP `Authorization`, afin de ne jamais l'exposer dans le bundle client :
>
> ```http
> Authorization: Apikey <MELBOURNE_API_KEY>
> ```

### Schéma des champs

| Champ | Type | Label | Description |
| :--- | :--- | :--- | :--- |
| `id` | `int` | `ID` | Identifiant unique de l'enregistrement |
| `location_id` | `int` | `Location_ID` | Identifiant numérique du capteur / emplacement (facette) |
| `sensing_date` | `date` | `Sensing_Date` | Date de la mesure (`YYYY-MM-DD`, facette) |
| `hourday` | `int` | `HourDay` | Heure de la journée de `0` à `23` (facette) |
| `direction_1` | `int` | `Direction_1` | Nombre de piétons détectés dans la direction 1 |
| `direction_2` | `int` | `Direction_2` | Nombre de piétons détectés dans la direction 2 |
| `pedestriancount` | `int` | `Total_of_Directions` | Comptage total pour l'heure (`direction_1 + direction_2`) |
| `sensor_name` | `text` | `Sensor_Name` | Nom lisible du capteur (ex. `Eli368_T`) |
| `location` | `geo_point_2d` | `Location` | Coordonnées géographiques `{ "lon": number, "lat": number }` |

### Exemples de requêtes ODSQL

L'API supporte le langage de requête **ODSQL** (`select`, `where`, `group_by`, `order_by`, `limit`, `offset`) directement en paramètres de requête :

1. **Affluence moyenne et totale par heure de la journée :**
   ```text
   /records?select=hourday,avg(pedestriancount) as avg_count,sum(pedestriancount) as total_count&group_by=hourday&order_by=hourday ASC&limit=24
   ```

2. **Top 10 des capteurs les plus fréquentés sur une année (ex. 2025) :**
   ```text
   /records?select=location_id,sensor_name,sum(pedestriancount) as total&where=year(sensing_date)=2025&group_by=location_id,sensor_name&order_by=total DESC&limit=10
   ```

3. **Série temporelle mensuelle pour un capteur précis (`location_id = 181`) :**
   ```text
   /records?select=date_format(sensing_date,'YYYY-MM') as month,sum(pedestriancount) as total&where=location_id=181&group_by=month&order_by=month ASC&limit=100
   ```

4. **Exporter un grand volume de données :**
   Pour dépasser les limites de pagination de `/records`, utilisez l'endpoint `/exports/json` ou `/exports/csv` avec les mêmes paramètres `where` / `select` / `group_by`.

---

## 4. Initialisation du projet (Collaborateurs)

### Prérequis

Assurez-vous d'avoir installé sur votre machine :
- **Docker** & **Docker Compose** (`docker compose version`)
- **Node.js >= 20** et **npm**
- **Python 3** (utilisé par le pipeline ETL des villes françaises)
- **curl**, **unzip** et **make**

### Initialisation en une commande (recommandé)

Après avoir cloné le dépôt :

```bash
git clone https://github.com/Wyterrr/Melbourne-Pedestrian.git
cd Melbourne-Pedestrian
make init
```

Le script [`scripts/init.sh`](./scripts/init.sh) exécute automatiquement toutes les étapes nécessaires :
1. Crée `.env.local` à partir de `.env.example` (si absent).
2. Installe les dépendances Node.js (`npm install` si `node_modules/` est absent).
3. Démarre PostgreSQL 17 dans Docker (`docker compose up -d db`) et attend qu'il soit prêt.
4. Applique les scripts SQL d'initialisation (`01_schema.sql`, `02_analytics_views.sql`, `03_etl_metadata.sql`).
5. Télécharge et importe le jeu de données complet de **Melbourne** (~7,64 M de mesures, 134 capteurs).
6. Extrait et charge les données **Lyon** et **Toulouse** sur les 30 derniers jours via l'ETL Python (`scripts/etl/run-daily-etl.sh`), puis rafraîchit les vues matérialisées.
7. Affiche un récapitulatif des capteurs et mesures chargés par ville.

#### Variante rapide (sans télécharger les archives historiques de Melbourne)

Si vous souhaitez démarrer rapidement uniquement avec **Lyon** et **Toulouse** (quelques secondes au lieu de plusieurs minutes pour les CSV de Melbourne) :

```bash
make init-fast
# équivalent à : bash scripts/init.sh --skip-melbourne --etl-days 14
```

Vous pourrez toujours importer Melbourne plus tard avec `make data-melbourne`.

#### Vérifier l'état de la base et lancer l'application

```bash
# Vérifier le nombre de capteurs et de mesures par ville
make db-status

# Démarrer l'application Next.js en local
make dev
# -> http://localhost:3000
```

---

## 5. Détail de la configuration & commandes Make

### Variables d'environnement

Si vous configurez manuellement `.env.local` :

```bash
cp .env.example .env.local
```

Contenu attendu dans `.env.local` :

```env
MELBOURNE_API_BASE_URL=https://data.melbourne.vic.gov.au
MELBOURNE_API_KEY=votre_cle_api_melbourne

POSTGRES_USER=melbourne
POSTGRES_PASSWORD=melbourne
POSTGRES_DB=melbourne_pedestrian
POSTGRES_PORT=5432
DATABASE_URL=postgresql://melbourne:melbourne@localhost:5432/melbourne_pedestrian
```

> **Important :** Le fichier `.env.local` est ignoré par Git (`.gitignore`). **Ne commitez jamais** votre clé API sur le dépôt.

### Commandes `make` disponibles

| Commande | Description |
| :--- | :--- |
| `make init` | Initialisation complète (`.env.local`, `npm install`, DB, Melbourne + Lyon + Toulouse) |
| `make init-fast` | Initialisation rapide sans les archives CSV de Melbourne (Lyon + Toulouse sur 14 jours) |
| `make db-up` | Démarre PostgreSQL et applique les 3 scripts SQL d'initialisation |
| `make db-status` | Affiche le nombre de capteurs, de mesures et les dates min/max par ville |
| `make db-psql` | Ouvre un shell `psql` dans le conteneur PostgreSQL |
| `make db-down` | Arrête les conteneurs Docker (conserve le volume `postgres_data`) |
| `make db-reset` | Supprime le volume PostgreSQL et réinitialise une base vierge |
| `make data-melbourne` | Télécharge (`download-data.sh`) et importe (`import-data.sh`) Melbourne |
| `make data-fr` | Lance l'ETL pour Lyon et Toulouse (`DAYS=30` par défaut, ex: `make data-fr DAYS=7`) |
| `make data-lyon` | Lance l'ETL uniquement pour Lyon |
| `make data-toulouse` | Lance l'ETL uniquement pour Toulouse |
| `make etl-test` | Exécute les tests unitaires Python du pipeline ETL |
| `make dev` | Lance Next.js en développement (`npm run dev`) |
| `make build` | Compile Next.js pour la production |
| `make lint` | Exécute ESLint sur le projet |

### Lancer toute la stack avec Docker Compose (optionnel)

```bash
docker compose up --build
```

- Application Next.js : [http://localhost:3000](http://localhost:3000)
- Base de données PostgreSQL : `localhost:5432` (dans le conteneur `web`, `DATABASE_URL` pointe automatiquement vers l'hôte `db`)

---

## 6. Base de données PostgreSQL

Le schéma initial est automatiquement exécuté au premier démarrage du conteneur `db` via [`db/init/01_schema.sql`](./db/init/01_schema.sql).

### Table `sensors`

Métadonnées des capteurs (issues du dataset *Sensor Locations*) : `location_id` (`PRIMARY KEY`), `sensor_description`, `sensor_name`, `installation_date`, `note`, `location_type`, `status`, `direction_1`, `direction_2`, `latitude`, `longitude`, `synced_at`.

### Table `pedestrian_counts`

| Colonne | Type SQL | Notes |
| :--- | :--- | :--- |
| `location_id` | `INTEGER NOT NULL` | Identifiant du capteur *(clé primaire composite)* |
| `sensing_date` | `DATE NOT NULL` | Date de la mesure *(clé primaire composite)* |
| `hourday` | `SMALLINT NOT NULL` | Heure `0` à `23` *(clé primaire composite)* |
| `source_id` | `BIGINT` | Identifiant d'origine du CSV ou de l'API (`BIGINT` requis) |
| `direction_1` | `INTEGER` | Comptage direction 1 (`NULL` pour l'archive 2009–2022) |
| `direction_2` | `INTEGER` | Comptage direction 2 (`NULL` pour l'archive 2009–2022) |
| `pedestriancount` | `INTEGER NOT NULL` | Total des passages |
| `sensor_name` | `TEXT` | Nom du capteur |
| `latitude` | `DOUBLE PRECISION` | Latitude (`location.lat` ou enrichie depuis `sensors`) |
| `longitude` | `DOUBLE PRECISION` | Longitude (`location.lon` ou enrichie depuis `sensors`) |
| `synced_at` | `TIMESTAMPTZ NOT NULL` | Horodatage de synchronisation (`NOW()` par défaut) |

- **Clé primaire composite** : `PRIMARY KEY (location_id, sensing_date, hourday)` — garantit l'absence de doublons lors du chevauchement entre archives et lors des futures synchronisations API.
- **Index analytiques** : `(sensing_date, hourday)`, `(sensor_name)` et `(source_id)`.

Se connecter à PostgreSQL avec `psql` :

```bash
docker compose exec db psql -U melbourne -d melbourne_pedestrian
```

---

## 7. Scripts disponibles

| Commande | Description |
| :--- | :--- |
| `npm run dev` | Démarre le serveur de développement Next.js avec rechargement à chaud |
| `npm run build` | Compile l'application pour la production |
| `npm run start` | Lance le serveur de production (après `npm run build`) |
| `npm run lint` | Exécute ESLint sur l'ensemble du projet |
| `npm run db:download` | Télécharge les archives CSV historiques (2009–2026) et les capteurs dans `data/` |
| `npm run db:import` | Importe et dédoublonne tous les CSV de `data/` dans PostgreSQL via `COPY` |

---

## 8. Structure du projet

```text
Melbourne-Pedestrian/
├── data/                   # Exports CSV & fichiers ETL locaux (ignoré par Git et Docker)
├── db/
│   └── init/
│       ├── 01_schema.sql           # Schéma initial PostgreSQL (sensors + pedestrian_counts)
│       ├── 02_analytics_views.sql  # Vues matérialisées analytiques
│       └── 03_etl_metadata.sql     # Colonnes multi-villes (city) & suivi ETL (etl_runs)
├── public/                 # Ressources statiques (SVG, images)
├── scripts/
│   ├── init.sh             # Script d'initialisation complète pour les collaborateurs
│   ├── download-data.sh    # Téléchargement des archives CSV Melbourne
│   ├── import-data.sh      # Import massif COPY + dédoublonnage Melbourne
│   └── etl/                # Pipeline ETL multi-villes (Lyon, Toulouse, Schéma national)
├── src/
│   └── app/                # Routes, layouts, API et pages Next.js (App Router)
│       ├── globals.css     # Styles globaux & configuration Tailwind
│       ├── layout.tsx      # Layout racine
│       ├── page.tsx        # Carte 3D interactive
│       └── analytics/      # Carte analytique
├── Makefile                # Raccourcis d'init, DB, ETL et build
├── .dockerignore           # Fichiers exclus du contexte de build Docker
├── .env.example            # Modèle des variables d'environnement (suivi par Git)
├── .env.local              # Variables locales secrètes (ignoré par Git)
├── .gitignore              # Fichiers et dossiers exclus de Git
├── AGENTS.md               # Instructions Next.js pour assistants IA
├── Dockerfile              # Image multi-stage Next.js (dev & runner standalone)
├── docker-compose.yml      # Orchestration Next.js (web) + PostgreSQL 17 (db)
├── eslint.config.mjs       # Configuration ESLint
├── next.config.ts          # Configuration Next.js
├── openapi.json            # Spécification OpenAPI v3 de l'API Explore v2.1
├── package.json            # Dépendances et scripts npm
└── tsconfig.json           # Configuration TypeScript
```

---

## 9. Collaboration & Workflow Git

Pour travailler efficacement à deux sans conflits sur `main` :

1. **Toujours partir d'une branche `main` à jour** avant de commencer une tâche :
   ```bash
   git checkout main
   git pull origin main
   ```
2. **Créer une branche dédiée** par fonctionnalité ou correctif :
   ```bash
   git checkout -b feat/nom-fonctionnalite
   # ou fix/nom-correctif, docs/mise-a-jour-readme
   ```
3. **Rédiger des commits clairs** (format *Conventional Commits* recommandé) :
   - `feat:` ajout d'une fonctionnalité (ex. `feat: add hourly traffic chart`)
   - `fix:` correction de bug
   - `docs:` documentation
   - `refactor:` amélioration interne sans changement fonctionnel
   - `chore:` maintenance, dépendances, configuration
4. **Vérifier le build et le linter** avant de pousser :
   ```bash
   npm run lint && npm run build
   ```
5. **Pousser la branche et ouvrir une Pull Request** sur GitHub pour relecture croisée avant de fusionner dans `main`.

---

## 10. Pistes d'analyses envisagées

- **Profils horaires et hebdomadaires** : identifier les heures de pointe en semaine vs le week-end.
- **Tendances historiques (2009 à aujourd'hui)** : observer l'évolution saisonnière et les ruptures (ex. période 2020–2022 vs reprise).
- **Classement des capteurs** : comparer les zones les plus fréquentées (`sensor_name`, `location_id`).
- **Cartographie interactive** : visualiser les capteurs sur une carte de Melbourne à partir du champ `location` (`lat`, `lon`).
- **Analyse directionnelle** : comparer `direction_1` vs `direction_2` selon les tranches horaires (flux entrants / sortants).
- **Enrichissement multi-dataset** : croiser `location_id` avec le dataset [*Pedestrian Counting System - Sensor Locations*](https://data.melbourne.vic.gov.au/explore/dataset/pedestrian-counting-system-sensor-locations/information/) pour obtenir l'état et les métadonnées détaillées de chaque capteur.
