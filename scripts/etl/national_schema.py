#!/usr/bin/env python3
"""
ETL multi-villes basé sur le Schéma national de comptage des mobilités
(sites.csv, channels.csv, measures.csv) pour Lyon (DataGrandLyon) et Rennes
(Open Data Rennes Métropole).

Responsabilités :
1. Extraction depuis les APIs sources (Lyon & Rennes) -> normalisation au Schéma national.
2. Validation stricte du Schéma national (intégrité, coordonnées, valeurs aberrantes).
3. Agrégation horaire en heure locale (Europe/Paris) + ventilation directionnelle (IN/OUT).
4. Export de fichiers CSV de staging prêts pour l'import transactionnel PostgreSQL.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import json
import math
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable
from zoneinfo import ZoneInfo

PARIS_TZ = ZoneInfo("Europe/Paris")

SITES_HEADERS = [
    "site_id",
    "site_name",
    "latitude",
    "longitude",
    "insee",
    "road_name",
    "road_type",
    "external_ids",
]

CHANNELS_HEADERS = [
    "channel_id",
    "site_id",
    "channel_name",
    "practices",
    "orientation",
    "fetching_method",
    "time_step",
    "date_start",
    "date_end",
]

MEASURES_HEADERS = [
    "channel_id",
    "counter_id",
    "intensity",
    "date",
    "interval",
    "validity",
]

PG_SENSORS_HEADERS = [
    "city",
    "external_site_id",
    "sensor_name",
    "sensor_description",
    "installation_date",
    "status",
    "direction_1",
    "direction_2",
    "latitude",
    "longitude",
]

PG_HOURLY_HEADERS = [
    "city",
    "external_site_id",
    "sensing_date",
    "hourday",
    "direction_1",
    "direction_2",
    "pedestriancount",
    "sensor_name",
    "latitude",
    "longitude",
]

MAX_HOURLY_COUNT_SANITY = 100_000


@dataclass(frozen=True)
class CityConfig:
    city_id: str
    label: str
    lat_min: float
    lat_max: float
    lon_min: float
    lon_max: float
    timezone: str = "Europe/Paris"


CITY_CONFIGS: dict[str, CityConfig] = {
    "lyon": CityConfig(
        city_id="lyon",
        label="Métropole de Lyon",
        lat_min=45.45,
        lat_max=46.00,
        lon_min=4.55,
        lon_max=5.20,
    ),
    "toulouse": CityConfig(
        city_id="toulouse",
        label="Toulouse Métropole",
        lat_min=43.45,
        lat_max=43.75,
        lon_min=1.25,
        lon_max=1.65,
    ),
    "rennes": CityConfig(
        city_id="rennes",
        label="Rennes Métropole",
        lat_min=47.90,
        lat_max=48.35,
        lon_min=-2.05,
        lon_max=-1.35,
    ),
}


@dataclass
class ValidationReport:
    status: str  # "OK" | "SKIPPED_EMPTY" | "FAILED_VALIDATION"
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    sites_count: int = 0
    channels_count: int = 0
    measures_raw_count: int = 0
    hourly_rows_count: int = 0
    rejected_measures_count: int = 0


def http_get_text(url: str, timeout: int = 45, retries: int = 3) -> str:
    """Télécharge une ressource HTTP avec tentatives et backoff exponentiel."""
    last_err: Exception | None = None
    headers = {
        "User-Agent": "PedestrianMobilityETL/1.0 (+national-schema)",
        "Accept": "application/json, text/csv, */*",
    }
    for attempt in range(1, retries + 1):
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read()
                return raw.decode("utf-8-sig")
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError) as exc:
            last_err = exc
            if attempt < retries:
                time.sleep(1.5 * attempt)
    raise RuntimeError(f"Échec HTTP après {retries} tentatives sur {url}: {last_err}")


def parse_french_float(val: Any) -> float | None:
    """Parse un flottant acceptant la virgule décimale française."""
    if val is None:
        return None
    s = str(val).strip().replace(",", ".")
    if not s:
        return None
    try:
        num = float(s)
        return num if math.isfinite(num) else None
    except ValueError:
        return None


def parse_iso_datetime(raw: str) -> dt.datetime | None:
    """Parse un timestamp ISO / DataGrandLyon et le convertit en heure de Paris."""
    s = (raw or "").strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(s)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=PARIS_TZ)
    return parsed.astimezone(PARIS_TZ)


def normalize_direction_bucket(orientation: str | None, channel_name: str | None) -> str:
    """Classe un canal vers 'dir1', 'dir2' ou 'total' pour mapper direction_1 / direction_2."""
    ori = (orientation or "").strip().upper()
    name = (channel_name or "").strip().upper()
    if ori.startswith("DIR1:"):
        return "dir1"
    if ori.startswith("DIR2:"):
        return "dir2"
    if ori in {"IN", "ENTRANT", "N", "E", "1"} or " IN" in name or "ENTR" in name:
        return "dir1"
    if ori in {"OUT", "SORTANT", "S", "W", "O", "2"} or " OUT" in name or "SORT" in name:
        return "dir2"
    return "total"


def clean_orientation_label(orientation: str | None) -> str:
    s = (orientation or "").strip()
    if s.upper().startswith(("DIR1:", "DIR2:")):
        return s.split(":", 1)[1].strip()
    return s


def chunked(items: list[str], size: int) -> Iterable[list[str]]:
    for i in range(0, len(items), size):
        yield items[i : i + size]


# ---------------------------------------------------------------------------
# Adaptateur LYON (DataGrandLyon -> Schéma national)
# ---------------------------------------------------------------------------

LYON_SITES_URL = (
    "https://data.grandlyon.com/fr/datapusher/ws/rdata/"
    "pvo_patrimoine_voirie.pvocomptagesite/all.csv"
)
LYON_CHANNELS_URL = (
    "https://data.grandlyon.com/fr/datapusher/ws/rdata/"
    "pvo_patrimoine_voirie.pvocomptagechannel/all.csv"
)
LYON_MEASURES_JSON_URL = (
    "https://data.grandlyon.com/fr/datapusher/ws/timeseries/"
    "pvo_patrimoine_voirie.pvocomptagemeasure/all.json"
)


def extract_lyon_national_schema(
    start_date: dt.date,
    end_date: dt.date,
    allowed_practices: set[str],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Extrait Sites, Channels et Measures de Lyon vers le Schéma national."""
    # 1. Channels (filtrés côté API sur PEDESTRIAN quand possible)
    ch_url = LYON_CHANNELS_URL
    if allowed_practices == {"pedestrian"}:
        ch_url += "?mobility_type__eq=PEDESTRIAN"
    ch_text = http_get_text(ch_url, timeout=60).lstrip("\ufeff")
    ch_reader = csv.DictReader(io.StringIO(ch_text), delimiter=";")

    channels: list[dict[str, Any]] = []
    wanted_site_ids: set[str] = set()
    wanted_channel_ids: list[str] = []

    for row in ch_reader:
        mobility = (row.get("mobility_type") or "").strip().lower()
        if mobility not in allowed_practices:
            continue
        channel_id = (row.get("channel_id") or "").strip()
        site_id = (row.get("site_id") or "").strip()
        if not channel_id or not site_id:
            continue
        direction = (
            (row.get("provider_direction_code") or "").strip()
            or (row.get("direction") or "").strip()
        )
        channels.append(
            {
                "channel_id": channel_id,
                "site_id": site_id,
                "channel_name": (
                    (row.get("comment") or "").strip()
                    or (row.get("data_provider_name") or "").strip()
                    or channel_id
                ),
                "practices": mobility,
                "orientation": direction,
                "fetching_method": (row.get("counter_transmission_type") or "").strip().lower() or "automatic",
                "time_step": (row.get("time_step") or "").strip() or "3600",
                "date_start": (row.get("started_at") or "").strip(),
                "date_end": (row.get("ended_at") or "").strip(),
            }
        )
        wanted_site_ids.add(site_id)
        wanted_channel_ids.append(channel_id)

    # 2. Sites
    sites_text = http_get_text(LYON_SITES_URL, timeout=60).lstrip("\ufeff")
    sites_reader = csv.DictReader(io.StringIO(sites_text), delimiter=";")
    sites: list[dict[str, Any]] = []
    for row in sites_reader:
        site_id = (row.get("site_id") or "").strip()
        if site_id not in wanted_site_ids:
            continue
        lat = parse_french_float(row.get("lat") or row.get("ylat"))
        lon = parse_french_float(row.get("lon") or row.get("xlong"))
        sites.append(
            {
                "site_id": site_id,
                "site_name": (row.get("site_name") or site_id).strip(),
                "latitude": lat,
                "longitude": lon,
                "insee": (row.get("fr_insee_code") or "").strip(),
                "road_name": (row.get("site_name") or "").strip(),
                "road_type": (row.get("infrastructure_type") or "").strip(),
                "external_ids": (row.get("external_ids") or "").strip(),
            }
        )

    # 3. Measures paginées via all.json (évite la troncature à 1000 lignes)
    measures: list[dict[str, Any]] = []
    end_exclusive = end_date + dt.timedelta(days=1)
    for batch in chunked(wanted_channel_ids, 25):
        params = urllib.parse.urlencode(
            {
                "start_datetime__gte": start_date.isoformat(),
                "start_datetime__lt": end_exclusive.isoformat(),
                "channel_id__in": ",".join(batch),
                "maxfeatures": "5000",
            }
        )
        next_url: str | None = f"{LYON_MEASURES_JSON_URL}?{params}"
        while next_url:
            payload = json.loads(http_get_text(next_url, timeout=60))
            for rec in payload.get("values", []):
                start_dt = parse_iso_datetime(str(rec.get("start_datetime") or ""))
                end_dt = parse_iso_datetime(str(rec.get("end_datetime") or ""))
                interval_s = (
                    int((end_dt - start_dt).total_seconds())
                    if start_dt and end_dt and end_dt > start_dt
                    else 3600
                )
                measures.append(
                    {
                        "channel_id": str(rec.get("channel_id") or "").strip(),
                        "counter_id": str(rec.get("counter_id") or "").strip(),
                        "intensity": rec.get("count"),
                        "date": str(rec.get("start_datetime") or "").strip(),
                        "interval": str(interval_s),
                        "validity": "1",
                    }
                )
            next_url = payload.get("next")

    return sites, channels, measures


# ---------------------------------------------------------------------------
# Adaptateur RENNES (OpenDataSoft v2.1 -> Schéma national)
# ---------------------------------------------------------------------------

RENNES_SITES_URL = (
    "https://data.rennesmetropole.fr/api/explore/v2.1/catalog/datasets/"
    "eco-counter-sites/records"
)
RENNES_DATA_EXPORT_URL = (
    "https://data.rennesmetropole.fr/api/explore/v2.1/catalog/datasets/"
    "eco-counter-data/exports/csv"
)

ECOCOUNTER_USERTYPE_MAP = {
    1: "pedestrian",
    2: "bike",
    4: "car",
    5: "bus",
    6: "minibus",
    7: "multimodal",
    8: "motorbike",
    13: "e-scooter",
    14: "truck",
    15: "cargo-bike",
    16: "motorized",
}


def extract_rennes_national_schema(
    start_date: dt.date,
    end_date: dt.date,
    allowed_practices: set[str],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Extrait eco-counter-sites & eco-counter-data vers le Schéma national."""
    # 1. Sites (pagination offset par tranches de 100)
    raw_sites: list[dict[str, Any]] = []
    offset = 0
    while True:
        url = f"{RENNES_SITES_URL}?limit=100&offset={offset}"
        payload = json.loads(http_get_text(url, timeout=45))
        batch = payload.get("results", [])
        raw_sites.extend(batch)
        if len(raw_sites) >= int(payload.get("total_count", 0)) or not batch:
            break
        offset += 100

    sites: list[dict[str, Any]] = []
    channels: list[dict[str, Any]] = []
    # Mapping (site_id, sens_code) -> liste de channel_ids compatibles
    site_to_channels: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for s in raw_sites:
        site_id = str(s.get("id") or "").strip()
        if not site_id:
            continue

        raw_channels = s.get("channels")
        parsed_channels: list[dict[str, Any]] = []
        if isinstance(raw_channels, str) and raw_channels.strip():
            try:
                parsed_channels = json.loads(raw_channels)
            except json.JSONDecodeError:
                parsed_channels = []
        elif isinstance(raw_channels, list):
            parsed_channels = raw_channels

        matching_channels: list[dict[str, Any]] = []
        if parsed_channels:
            for ch in parsed_channels:
                ut = ch.get("userType")
                practice = ECOCOUNTER_USERTYPE_MAP.get(ut, "other")
                if practice not in allowed_practices:
                    continue
                sens_val = ch.get("sens")
                orientation = "IN" if sens_val == 1 else "OUT" if sens_val == 2 else "TOTAL"
                ch_entry = {
                    "channel_id": str(ch.get("id") or f"{site_id}_{orientation}"),
                    "site_id": site_id,
                    "channel_name": str(ch.get("name") or s.get("name") or site_id).strip(),
                    "practices": practice,
                    "orientation": orientation,
                    "fetching_method": "automatic",
                    "time_step": str(int(ch.get("interval") or s.get("interval") or 60) * 60),
                    "date_start": str(ch.get("firstData") or s.get("firstdata") or "").strip(),
                    "date_end": "",
                }
                matching_channels.append(ch_entry)
        else:
            ut = s.get("usertype")
            practice = ECOCOUNTER_USERTYPE_MAP.get(ut, "other")
            if practice in allowed_practices:
                matching_channels.append(
                    {
                        "channel_id": f"{site_id}_total",
                        "site_id": site_id,
                        "channel_name": str(s.get("name") or site_id).strip(),
                        "practices": practice,
                        "orientation": "TOTAL",
                        "fetching_method": "automatic",
                        "time_step": str(int(s.get("interval") or 60) * 60),
                        "date_start": str(s.get("firstdata") or "").strip(),
                        "date_end": "",
                    }
                )

        if not matching_channels:
            continue

        sites.append(
            {
                "site_id": site_id,
                "site_name": str(s.get("name") or site_id).strip(),
                "latitude": parse_french_float(s.get("latitude")),
                "longitude": parse_french_float(s.get("longitude")),
                "insee": "35238",
                "road_name": str(s.get("name") or "").strip(),
                "road_type": str(s.get("type") or "").strip(),
                "external_ids": str(s.get("counter") or "").strip(),
            }
        )
        for ch_entry in matching_channels:
            channels.append(ch_entry)
            site_to_channels[site_id].append(ch_entry)

    # 2. Measures via export CSV ODS v2.1 (filtré sur la fenêtre de dates)
    end_exclusive = end_date + dt.timedelta(days=1)
    where_clause = (
        f"date >= '{start_date.isoformat()}T00:00:00+00:00' "
        f"AND date < '{end_exclusive.isoformat()}T00:00:00+00:00'"
    )
    params = urllib.parse.urlencode(
        {
            "use_labels": "false",
            "delimiter": ",",
            "where": where_clause,
        }
    )
    csv_text = http_get_text(f"{RENNES_DATA_EXPORT_URL}?{params}", timeout=60)
    reader = csv.DictReader(io.StringIO(csv_text), delimiter=",")

    measures: list[dict[str, Any]] = []
    for row in reader:
        site_id = (row.get("id") or "").strip()
        if site_id not in site_to_channels:
            continue
        # eco-counter-data agrège au niveau du site (sens="5" pour total site)
        target_channel = site_to_channels[site_id][0]
        raw_date = (row.get("isodate") or row.get("date") or "").strip()
        status_str = (row.get("status") or "0").strip()
        measures.append(
            {
                "channel_id": target_channel["channel_id"],
                "counter_id": (row.get("counter") or "").strip(),
                "intensity": row.get("counts"),
                "date": raw_date,
                "interval": target_channel["time_step"] or "3600",
                "validity": "1" if status_str in {"0", ""} else "0",
            }
        )

    return sites, channels, measures


# ---------------------------------------------------------------------------
# Adaptateur TOULOUSE (OpenDataSoft v2.1 2024/2025 -> Schéma national)
# ---------------------------------------------------------------------------

TOULOUSE_DATASETS = [
    (
        2024,
        "https://data.toulouse-metropole.fr/api/explore/v2.1/catalog/datasets/"
        "comptages-upcity-2024/exports/csv",
    ),
    (
        2025,
        "https://data.toulouse-metropole.fr/api/explore/v2.1/catalog/datasets/"
        "comptages-routiers-et-pietons-2025/exports/csv",
    ),
]


def _format_toulouse_direction(raw_dir: str) -> str:
    s = raw_dir.strip()
    if s.lower().startswith("vers "):
        s = s[5:].strip()
    if not s:
        return ""
    return s[0].upper() + s[1:]


def extract_toulouse_national_schema(
    start_date: dt.date,
    end_date: dt.date,
    allowed_practices: set[str],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Extrait les comptages horaires piétons de Toulouse (2024/2025) vers le Schéma national."""
    if "pedestrian" not in allowed_practices:
        return [], [], []

    end_exclusive = end_date + dt.timedelta(days=1)
    where_clause = (
        f"started_at >= '{start_date.isoformat()}T00:00:00+00:00' "
        f"AND started_at < '{end_exclusive.isoformat()}T00:00:00+00:00'"
    )

    site_meta: dict[str, dict[str, Any]] = {}
    site_dirs: dict[str, set[str]] = defaultdict(set)
    raw_rows: list[tuple[str, str, str, str, str]] = []

    for ds_year, base_url in TOULOUSE_DATASETS:
        if end_date.year < ds_year or start_date.year > ds_year:
            continue
        params = urllib.parse.urlencode(
            {
                "use_labels": "false",
                "delimiter": ",",
                "where": where_clause,
            }
        )
        csv_text = http_get_text(f"{base_url}?{params}", timeout=120).lstrip("\ufeff")
        reader = csv.DictReader(io.StringIO(csv_text), delimiter=",")
        for row in reader:
            street = (row.get("street_name") or "").strip()
            lat = parse_french_float(row.get("latitude"))
            lon = parse_french_float(row.get("longitude"))
            started_at = (row.get("started_at") or "").strip()
            ped = (row.get("pedestrian_count") or "").strip()
            if not street or lat is None or lon is None or not started_at or ped == "":
                continue

            site_id = f"{street}@{lat:.5f},{lon:.5f}"
            if site_id not in site_meta:
                site_meta[site_id] = {
                    "site_id": site_id,
                    "site_name": street,
                    "latitude": lat,
                    "longitude": lon,
                    "insee": "31555",
                    "road_name": street,
                    "road_type": "UPCITY_SENSOR",
                    "external_ids": "",
                }

            dir_label = _format_toulouse_direction(row.get("direction") or "") or "Unique"
            site_dirs[site_id].add(dir_label)
            raw_rows.append((site_id, dir_label, started_at, (row.get("ended_at") or "").strip(), ped))

    sites = list(site_meta.values())
    channels: list[dict[str, Any]] = []
    dir_to_channel: dict[tuple[str, str], str] = {}

    for sid, dirs_set in sorted(site_dirs.items()):
        sorted_dirs = sorted(dirs_set)
        for idx, d_label in enumerate(sorted_dirs):
            prefix = "DIR1:" if idx == 0 else "DIR2:" if idx == 1 else ""
            ch_id = f"{sid}::{d_label}"
            dir_to_channel[(sid, d_label)] = ch_id
            channels.append(
                {
                    "channel_id": ch_id,
                    "site_id": sid,
                    "channel_name": f"{site_meta[sid]['site_name']} ({d_label})",
                    "practices": "pedestrian",
                    "orientation": f"{prefix}{d_label}" if len(sorted_dirs) >= 2 and idx < 2 else "TOTAL",
                    "fetching_method": "automatic",
                    "time_step": "3600",
                    "date_start": "",
                    "date_end": "",
                }
            )

    measures: list[dict[str, Any]] = []
    for sid, d_label, started_at, ended_at, ped in raw_rows:
        ch_id = dir_to_channel[(sid, d_label)]
        s_dt = parse_iso_datetime(started_at)
        e_dt = parse_iso_datetime(ended_at)
        interval_s = (
            int((e_dt - s_dt).total_seconds())
            if s_dt and e_dt and e_dt > s_dt
            else 3600
        )
        measures.append(
            {
                "channel_id": ch_id,
                "counter_id": sid,
                "intensity": ped,
                "date": started_at,
                "interval": str(interval_s),
                "validity": "1",
            }
        )

    return sites, channels, measures


# ---------------------------------------------------------------------------
# Validation du Schéma national & Agrégation horaire
# ---------------------------------------------------------------------------

def validate_and_aggregate(
    city_cfg: CityConfig,
    sites: list[dict[str, Any]],
    channels: list[dict[str, Any]],
    measures: list[dict[str, Any]],
    allow_empty_measures: bool = True,
) -> tuple[ValidationReport, list[dict[str, Any]], list[dict[str, Any]]]:
    """
    Valide le Schéma national (intégrité, coordonnées, plages de valeurs) et
    produit les tables de staging PostgreSQL (sensors + hourly counts).
    """
    report = ValidationReport(
        status="OK",
        sites_count=len(sites),
        channels_count=len(channels),
        measures_raw_count=len(measures),
    )

    if not sites:
        report.status = "SKIPPED_EMPTY" if allow_empty_measures else "FAILED_VALIDATION"
        report.warnings.append(f"[{city_cfg.city_id}] Aucun site éligible trouvé.")
        return report, [], []

    # 1. Validation des sites + unicité site_id + bounding box
    valid_sites: dict[str, dict[str, Any]] = {}
    for s in sites:
        sid = str(s.get("site_id") or "").strip()
        if not sid:
            report.errors.append("Site sans site_id détecté.")
            continue
        if sid in valid_sites:
            report.errors.append(f"Doublon site_id détecté: {sid}")
            continue
        lat = parse_french_float(s.get("latitude"))
        lon = parse_french_float(s.get("longitude"))
        if lat is None or lon is None:
            report.warnings.append(f"Site {sid} ignoré: coordonnées manquantes.")
            continue
        if not (city_cfg.lat_min <= lat <= city_cfg.lat_max and city_cfg.lon_min <= lon <= city_cfg.lon_max):
            report.errors.append(
                f"Site {sid} hors bounding box {city_cfg.city_id}: lat={lat}, lon={lon}"
            )
            continue
        valid_sites[sid] = {**s, "latitude": lat, "longitude": lon}

    # 2. Validation des channels + intégrité référentielle vers sites
    valid_channels: dict[str, dict[str, Any]] = {}
    site_directions: dict[str, dict[str, str]] = defaultdict(dict)
    site_start_dates: dict[str, str] = {}

    for ch in channels:
        cid = str(ch.get("channel_id") or "").strip()
        sid = str(ch.get("site_id") or "").strip()
        if not cid or not sid:
            report.errors.append(f"Channel invalide (channel_id={cid}, site_id={sid})")
            continue
        if cid in valid_channels:
            report.errors.append(f"Doublon channel_id détecté: {cid}")
            continue
        if sid not in valid_sites:
            # Site potentiellement ignoré pour coordonnées manquantes
            continue
        valid_channels[cid] = ch

        bucket = normalize_direction_bucket(ch.get("orientation"), ch.get("channel_name"))
        if bucket in {"dir1", "dir2"} and bucket not in site_directions[sid]:
            label = clean_orientation_label(ch.get("orientation")) or (
                "Entrant" if bucket == "dir1" else "Sortant"
            )
            site_directions[sid][bucket] = label

        ds = (ch.get("date_start") or "").strip()
        dt_start = parse_iso_datetime(ds)
        if dt_start is not None:
            iso_d = dt_start.date().isoformat()
            prev = site_start_dates.get(sid)
            if prev is None or iso_d < prev:
                site_start_dates[sid] = iso_d

    if report.errors:
        report.status = "FAILED_VALIDATION"
        return report, [], []

    if not measures:
        report.status = "SKIPPED_EMPTY" if allow_empty_measures else "FAILED_VALIDATION"
        report.warnings.append(
            f"[{city_cfg.city_id}] 0 mesure retournée sur la fenêtre demandée."
        )
        return report, [], []

    # 3. Validation & Agrégation horaire (heure locale Europe/Paris)
    now_limit = dt.datetime.now(PARIS_TZ) + dt.timedelta(days=1)
    hourly_agg: dict[tuple[str, dt.date, int], dict[str, int]] = defaultdict(
        lambda: {"dir1": 0, "dir2": 0, "total": 0}
    )

    for m in measures:
        cid = str(m.get("channel_id") or "").strip()
        if cid not in valid_channels:
            report.rejected_measures_count += 1
            continue

        if str(m.get("validity") or "1").strip() == "0":
            report.rejected_measures_count += 1
            continue

        raw_val = m.get("intensity")
        try:
            val_int = int(round(float(str(raw_val).strip())))
        except (TypeError, ValueError):
            report.rejected_measures_count += 1
            continue

        if val_int < 0 or val_int > MAX_HOURLY_COUNT_SANITY:
            report.rejected_measures_count += 1
            report.warnings.append(
                f"Mesure aberrante rejetée sur channel {cid}: intensity={val_int}"
            )
            continue

        parsed_dt = parse_iso_datetime(str(m.get("date") or ""))
        if parsed_dt is None or parsed_dt > now_limit:
            report.rejected_measures_count += 1
            continue

        ch = valid_channels[cid]
        sid = ch["site_id"]
        bucket = normalize_direction_bucket(ch.get("orientation"), ch.get("channel_name"))
        key = (sid, parsed_dt.date(), parsed_dt.hour)
        if bucket == "dir1":
            hourly_agg[key]["dir1"] += val_int
        elif bucket == "dir2":
            hourly_agg[key]["dir2"] += val_int
        hourly_agg[key]["total"] += val_int

    # Vérifier qu'aucun agrégat horaire ne dépasse le seuil de sanité
    hourly_rows: list[dict[str, Any]] = []
    for (sid, sdate, hour), counts in sorted(hourly_agg.items()):
        total = counts["total"]
        if total > MAX_HOURLY_COUNT_SANITY:
            report.errors.append(
                f"Total horaire aberrant ({total}) pour site={sid} date={sdate} h={hour}"
            )
            continue
        site = valid_sites[sid]
        has_dir = bool(site_directions[sid])
        hourly_rows.append(
            {
                "city": city_cfg.city_id,
                "external_site_id": sid,
                "sensing_date": sdate.isoformat(),
                "hourday": hour,
                "direction_1": counts["dir1"] if has_dir else "",
                "direction_2": counts["dir2"] if has_dir else "",
                "pedestriancount": total,
                "sensor_name": site["site_name"],
                "latitude": site["latitude"],
                "longitude": site["longitude"],
            }
        )

    if report.errors:
        report.status = "FAILED_VALIDATION"
        return report, [], []

    if not hourly_rows:
        report.status = "SKIPPED_EMPTY" if allow_empty_measures else "FAILED_VALIDATION"
        report.warnings.append(
            f"[{city_cfg.city_id}] Toutes les mesures ont été rejetées ou filtrées."
        )
        return report, [], []

    sensor_rows: list[dict[str, Any]] = []
    for sid, site in sorted(valid_sites.items()):
        dirs = site_directions[sid]
        sensor_rows.append(
            {
                "city": city_cfg.city_id,
                "external_site_id": sid,
                "sensor_name": site["site_name"],
                "sensor_description": site["road_name"] or site["site_name"],
                "installation_date": site_start_dates.get(sid, ""),
                "status": "A",
                "direction_1": dirs.get("dir1", ""),
                "direction_2": dirs.get("dir2", ""),
                "latitude": site["latitude"],
                "longitude": site["longitude"],
            }
        )

    report.hourly_rows_count = len(hourly_rows)
    return report, sensor_rows, hourly_rows


def write_csv(path: Path, headers: list[str], rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(
            f, fieldnames=headers, extrasaction="ignore", lineterminator="\n"
        )
        writer.writeheader()
        for r in rows:
            writer.writerow(r)


def run_city_etl(
    city: str,
    start_date: dt.date,
    end_date: dt.date,
    out_dir: Path,
    allowed_practices: set[str],
    allow_empty_measures: bool,
) -> ValidationReport:
    if city not in CITY_CONFIGS:
        raise ValueError(f"Ville inconnue: {city}")
    cfg = CITY_CONFIGS[city]

    if city == "lyon":
        sites, channels, measures = extract_lyon_national_schema(
            start_date, end_date, allowed_practices
        )
    elif city == "toulouse":
        sites, channels, measures = extract_toulouse_national_schema(
            start_date, end_date, allowed_practices
        )
    elif city == "rennes":
        sites, channels, measures = extract_rennes_national_schema(
            start_date, end_date, allowed_practices
        )
    else:
        raise ValueError(f"Adaptateur non implémenté pour {city}")

    # Sauvegarder les 3 fichiers canoniques du Schéma national
    write_csv(out_dir / "sites.csv", SITES_HEADERS, sites)
    write_csv(out_dir / "channels.csv", CHANNELS_HEADERS, channels)
    write_csv(out_dir / "measures.csv", MEASURES_HEADERS, measures)

    report, pg_sensors, pg_hourly = validate_and_aggregate(
        cfg, sites, channels, measures, allow_empty_measures=allow_empty_measures
    )

    if report.status == "OK":
        write_csv(out_dir / "pg_sensors.csv", PG_SENSORS_HEADERS, pg_sensors)
        write_csv(out_dir / "pg_hourly_counts.csv", PG_HOURLY_HEADERS, pg_hourly)

    manifest = {
        "city": city,
        "window_start": start_date.isoformat(),
        "window_end": end_date.isoformat(),
        "status": report.status,
        "sites_count": report.sites_count,
        "channels_count": report.channels_count,
        "measures_raw_count": report.measures_raw_count,
        "hourly_rows_count": report.hourly_rows_count,
        "rejected_measures_count": report.rejected_measures_count,
        "errors": report.errors,
        "warnings": report.warnings,
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    return report


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    today = dt.datetime.now(PARIS_TZ).date()
    parser = argparse.ArgumentParser(
        description="ETL Schéma national des mobilités (Lyon & Rennes)"
    )
    parser.add_argument("--city", required=True, choices=["lyon", "toulouse", "rennes"])
    parser.add_argument(
        "--days",
        type=int,
        default=3,
        help="Nombre de jours glissants à extraire (défaut: 3 pour rattraper les retards API)",
    )
    parser.add_argument("--start-date", type=str, default=None, help="YYYY-MM-DD")
    parser.add_argument("--end-date", type=str, default=None, help="YYYY-MM-DD")
    parser.add_argument(
        "--practices",
        type=str,
        default="pedestrian",
        help="Pratiques à inclure séparées par virgule (défaut: pedestrian)",
    )
    parser.add_argument(
        "--strict-nonempty",
        action="store_true",
        help="Échouer (exit 2) si 0 mesure valide est extraite",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=None,
        help="Répertoire de sortie des artefacts ETL",
    )
    args = parser.parse_args(argv)

    end_d = dt.date.fromisoformat(args.end_date) if args.end_date else today
    start_d = (
        dt.date.fromisoformat(args.start_date)
        if args.start_date
        else end_d - dt.timedelta(days=max(1, args.days) - 1)
    )
    if start_d > end_d:
        parser.error("--start-date doit être <= --end-date")

    args.resolved_start = start_d
    args.resolved_end = end_d
    args.resolved_practices = {
        p.strip().lower() for p in args.practices.split(",") if p.strip()
    }
    if not args.out_dir:
        args.out_dir = Path("data/etl") / args.city / today.isoformat()
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    report = run_city_etl(
        city=args.city,
        start_date=args.resolved_start,
        end_date=args.resolved_end,
        out_dir=args.out_dir,
        allowed_practices=args.resolved_practices,
        allow_empty_measures=not args.strict_nonempty,
    )
    print(
        json.dumps(
            {
                "city": args.city,
                "status": report.status,
                "sites": report.sites_count,
                "channels": report.channels_count,
                "measures_raw": report.measures_raw_count,
                "hourly_rows": report.hourly_rows_count,
                "rejected": report.rejected_measures_count,
                "warnings": report.warnings,
                "errors": report.errors,
            },
            ensure_ascii=False,
        )
    )
    if report.status == "FAILED_VALIDATION":
        return 2
    if report.status == "SKIPPED_EMPTY":
        return 10 if args.strict_nonempty else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
