# Melbourne Pedestrian — Analyse du trafic piétonnier

Application **Next.js** dédiée à l'analyse et à la visualisation des données horaires de comptage piéton de la ville de **Melbourne** (*Pedestrian Counting System*).

---

## 1. Présentation du projet

Ce dépôt sert de base collaborative pour explorer, agréger et visualiser les flux piétons mesurés par le réseau de capteurs installés dans les rues de Melbourne depuis 2009.

L'objectif est de construire une interface d'analyse interactive permettant d'étudier l'activité piétonne selon l'heure de la journée, les jours de la semaine, les mois, les zones géographiques et les directions de passage.

---

## 2. Stack technique

- **Framework** : [Next.js 16](https://nextjs.org/) (App Router, `src/`)
- **UI & Langage** : React 19, TypeScript
- **Styles** : Tailwind CSS v4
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

## 4. Démarrage rapide

### 1. Cloner le dépôt

```bash
git clone https://github.com/Wyterrr/Melbourne-Pedestrian.git
cd Melbourne-Pedestrian
```

### 2. Installer les dépendances

```bash
npm install
```

### 3. Configurer les variables d'environnement

Copiez le fichier modèle et renseignez votre clé API locale :

```bash
cp .env.example .env.local
```

Contenu attendu dans `.env.local` :

```env
MELBOURNE_API_BASE_URL=https://data.melbourne.vic.gov.au
MELBOURNE_API_KEY=votre_cle_api_melbourne
```

> **Important :** Le fichier `.env.local` est ignoré par Git (`.gitignore`). **Ne commitez jamais** votre clé API sur le dépôt.

### 4. Lancer le serveur de développement

```bash
npm run dev
```

Ouvrez ensuite [http://localhost:3000](http://localhost:3000) dans votre navigateur.

---

## 5. Scripts disponibles

| Commande | Description |
| :--- | :--- |
| `npm run dev` | Démarre le serveur de développement Next.js avec rechargement à chaud |
| `npm run build` | Compile l'application pour la production |
| `npm run start` | Lance le serveur de production (après `npm run build`) |
| `npm run lint` | Exécute ESLint sur l'ensemble du projet |

---

## 6. Structure du projet

```text
Melbourne-Pedestrian/
├── public/                 # Ressources statiques (SVG, images)
├── src/
│   └── app/                # Routes, layouts et pages Next.js (App Router)
│       ├── globals.css     # Styles globaux & configuration Tailwind
│       ├── layout.tsx      # Layout racine
│       └── page.tsx        # Page d'accueil
├── .env.example            # Modèle des variables d'environnement (suivi par Git)
├── .env.local              # Variables locales secrètes (ignoré par Git)
├── .gitignore              # Fichiers et dossiers exclus de Git
├── AGENTS.md               # Instructions Next.js pour assistants IA
├── eslint.config.mjs       # Configuration ESLint
├── next.config.ts          # Configuration Next.js
├── openapi.json            # Spécification OpenAPI v3 de l'API Explore v2.1
├── package.json            # Dépendances et scripts npm
└── tsconfig.json           # Configuration TypeScript
```

---

## 7. Collaboration & Workflow Git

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

## 8. Pistes d'analyses envisagées

- **Profils horaires et hebdomadaires** : identifier les heures de pointe en semaine vs le week-end.
- **Tendances historiques (2009 à aujourd'hui)** : observer l'évolution saisonnière et les ruptures (ex. période 2020–2022 vs reprise).
- **Classement des capteurs** : comparer les zones les plus fréquentées (`sensor_name`, `location_id`).
- **Cartographie interactive** : visualiser les capteurs sur une carte de Melbourne à partir du champ `location` (`lat`, `lon`).
- **Analyse directionnelle** : comparer `direction_1` vs `direction_2` selon les tranches horaires (flux entrants / sortants).
- **Enrichissement multi-dataset** : croiser `location_id` avec le dataset [*Pedestrian Counting System - Sensor Locations*](https://data.melbourne.vic.gov.au/explore/dataset/pedestrian-counting-system-sensor-locations/information/) pour obtenir l'état et les métadonnées détaillées de chaque capteur.
