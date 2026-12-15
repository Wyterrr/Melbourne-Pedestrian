# Workflow ETL — Lyon & Rennes (Schéma national des mobilités)

Ce pipeline extrait quotidiennement les comptages piétons de **Lyon** et **Rennes**, les normalise au format du **Schéma national de comptage des mobilités** (`sites.csv`, `channels.csv`, `measures.csv`), applique une batterie de contrôles qualité avant toute écriture, puis charge les données dans PostgreSQL de façon atomique sans bloquer l'application Next.js.

## Architecture

1. **`scripts/etl/national_schema.py`** :
   - **Extract** :
     - **Lyon (`data.grandlyon.com`)** : `pvocomptagesite`, `pvocomptagechannel` (`mobility_type=PEDESTRIAN`), `pvocomptagemeasure` (paginé via `all.json` par lots de canaux pour contourner la limite de 1 000 lignes de `all.csv`).
     - **Rennes (`data.rennesmetropole.fr`)** : `eco-counter-sites` + `eco-counter-data` (API Opendatasoft v2.1).
   - **Normalisation** : génération des 3 fichiers canoniques `sites.csv`, `channels.csv`, `measures.csv` dans `data/etl/<ville>/<date>/`.
   - **Validation pré-chargement** :
     - Unicité des `site_id` et `channel_id`, intégrité référentielle.
     - Coordonnées valides et comprises dans la *bounding box* de la métropole cible.
     - Rejet des valeurs négatives, aberrantes (`> 100 000/h`) ou datées dans le futur.
     - Détection de flux vide (`SKIPPED_EMPTY`) : si l'API renvoie 0 mesure piétonne (cas actuel sur `eco-counter-data` Rennes), le pipeline s'arrête proprement sans modifier la base.
   - **Agrégation horaire** : conversion en heure locale `Europe/Paris`, cumul des pas de temps infra-horaires (5 min / 15 min → 1 h) et ventilation directionnelle `direction_1` (IN) / `direction_2` (OUT).

2. **`scripts/etl/load_to_postgres.sh`** :
   - Applique `db/init/03_etl_metadata.sql` (`city`, `etl_sensor_mapping`, `etl_runs`).
   - Charge dans des tables `TEMP` puis exécute des assertions SQL transactionnelles (`BEGIN ... COMMIT` / `ROLLBACK` automatique en cas d'erreur), dont un **garde-fou anti-régression** (bloque si le nombre de capteurs chute de plus de 80 % par rapport à l'historique connu).
   - Mappe chaque `(city, external_site_id)` vers un `location_id INTEGER` stable (`>= 100000`, sans collision avec Melbourne).
   - Rafraîchit les vues matérialisées (`mv_sensor_yearly_stats`, `mv_sensor_dow_hour_stats`, `mv_sensor_summary`) via `REFRESH MATERIALIZED VIEW CONCURRENTLY` (zéro verrou de lecture pour l'app).

3. **Automatisation quotidienne** :
   - **GitHub Actions** : `.github/workflows/daily-etl.yml` (tous les jours à `04:15 UTC` + exécution manuelle `workflow_dispatch`).
   - **Cron serveur** (alternative locale/VPS) :
     ```cron
     15 5 * * * cd /chemin/vers/Melbourne-Pedestrian && bash scripts/etl/run-daily-etl.sh --city all --days 3 --app-url http://localhost:3000
     ```

## Commandes utiles

```bash
# Tester sans écrire en base (extraction réelle + validation)
bash scripts/etl/run-daily-etl.sh --city all --days 2 --dry-run

# Exécuter l'ETL complet sur Lyon et Rennes (Docker DB ou DATABASE_URL)
bash scripts/etl/run-daily-etl.sh --city all --days 3

# Rattrapage historique sur Lyon pour une plage précise
python3 scripts/etl/national_schema.py --city lyon --start-date 2026-11-01 --end-date 2026-11-30
bash scripts/etl/load_to_postgres.sh --city lyon --etl-dir data/etl/lyon/$(date +%Y-%m-%d)

# Lancer les tests unitaires ETL
python3 -m unittest discover -s scripts/etl -p "test_*.py" -v
```

> **Note sur Rennes :** sur `data.rennesmetropole.fr`, `eco-counter-sites` référence bien ~65 sites piétons/multimodaux, mais le jeu ouvert `eco-counter-data` ne publie actuellement des mesures que pour 3 totems et s'arrête en juillet 2026. Le workflow gère ce cas via le statut `SKIPPED_EMPTY` afin de préserver la base et d'alerter dans `etl_runs` jusqu'à réouverture des flux piétons rennais.
