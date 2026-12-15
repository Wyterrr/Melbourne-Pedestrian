import datetime as dt
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ETL_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(ETL_DIR))

import national_schema as etl  # noqa: E402


class TestNationalSchemaValidationAndAggregation(unittest.TestCase):
    def test_lyon_subhourly_and_directional_aggregation(self):
        cfg = etl.CITY_CONFIGS["lyon"]
        sites = [
            {
                "site_id": "69194.00013.02",
                "site_name": "Lyon Place Bellecour",
                "latitude": 45.7578,
                "longitude": 4.8320,
                "insee": "69382",
                "road_name": "Place Bellecour",
                "road_type": "PEDESTRIAN",
                "external_ids": "",
            }
        ]
        channels = [
            {
                "channel_id": "ch_in",
                "site_id": "69194.00013.02",
                "channel_name": "Bellecour IN",
                "practices": "pedestrian",
                "orientation": "IN",
                "fetching_method": "api",
                "time_step": "900",
                "date_start": "2024-01-01T00:00:00+01:00",
                "date_end": "",
            },
            {
                "channel_id": "ch_out",
                "site_id": "69194.00013.02",
                "channel_name": "Bellecour OUT",
                "practices": "pedestrian",
                "orientation": "OUT",
                "fetching_method": "api",
                "time_step": "900",
                "date_start": "2024-01-01T00:00:00+01:00",
                "date_end": "",
            },
        ]
        # 2 mesures de 15 min sur la même heure locale (10h CET) + 1 mesure UTC convertie en Paris (11h CET)
        measures = [
            {
                "channel_id": "ch_in",
                "counter_id": "C1",
                "intensity": 12,
                "date": "2026-12-14 10:00:00+01:00",
                "interval": "900",
                "validity": "1",
            },
            {
                "channel_id": "ch_in",
                "counter_id": "C1",
                "intensity": 18,
                "date": "2026-12-14 10:15:00+01:00",
                "interval": "900",
                "validity": "1",
            },
            {
                "channel_id": "ch_out",
                "counter_id": "C1",
                "intensity": 25,
                "date": "2026-12-14 10:30:00+01:00",
                "interval": "900",
                "validity": "1",
            },
            {
                "channel_id": "ch_in",
                "counter_id": "C1",
                "intensity": 40,
                "date": "2026-12-14T10:00:00+00:00",  # 11:00 Europe/Paris
                "interval": "3600",
                "validity": "1",
            },
        ]

        report, sensors, hourly = etl.validate_and_aggregate(
            cfg, sites, channels, measures, allow_empty_measures=False
        )
        self.assertEqual(report.status, "OK")
        self.assertEqual(len(sensors), 1)
        self.assertEqual(sensors[0]["direction_1"], "IN")
        self.assertEqual(sensors[0]["direction_2"], "OUT")
        self.assertEqual(len(hourly), 2)

        h10 = hourly[0]
        self.assertEqual(h10["sensing_date"], "2026-12-14")
        self.assertEqual(h10["hourday"], 10)
        self.assertEqual(h10["direction_1"], 30)
        self.assertEqual(h10["direction_2"], 25)
        self.assertEqual(h10["pedestriancount"], 55)

        h11 = hourly[1]
        self.assertEqual(h11["hourday"], 11)
        self.assertEqual(h11["pedestriancount"], 40)

    def test_rejects_out_of_bounding_box_coordinates(self):
        cfg = etl.CITY_CONFIGS["lyon"]
        sites = [
            {
                "site_id": "melbourne_intruder",
                "site_name": "Melbourne Central",
                "latitude": -37.8135,
                "longitude": 144.9651,
                "insee": "",
                "road_name": "",
                "road_type": "",
                "external_ids": "",
            }
        ]
        report, _, _ = etl.validate_and_aggregate(cfg, sites, [], [], allow_empty_measures=True)
        self.assertEqual(report.status, "FAILED_VALIDATION")
        self.assertTrue(any("hors bounding box" in e for e in report.errors))

    def test_rejects_negative_and_absurd_measures(self):
        cfg = etl.CITY_CONFIGS["rennes"]
        sites = [
            {
                "site_id": "100057441",
                "site_name": "Le Bastard",
                "latitude": 48.1128,
                "longitude": -1.6792,
                "insee": "35238",
                "road_name": "Rue Le Bastard",
                "road_type": "real",
                "external_ids": "",
            }
        ]
        channels = [
            {
                "channel_id": "ch1",
                "site_id": "100057441",
                "channel_name": "Le Bastard Piétons IN",
                "practices": "pedestrian",
                "orientation": "IN",
                "fetching_method": "automatic",
                "time_step": "3600",
                "date_start": "",
                "date_end": "",
            }
        ]
        measures = [
            {
                "channel_id": "ch1",
                "counter_id": "C1",
                "intensity": -5,
                "date": "2026-12-14T10:00:00+01:00",
                "interval": "3600",
                "validity": "1",
            },
            {
                "channel_id": "ch1",
                "counter_id": "C1",
                "intensity": 500000,
                "date": "2026-12-14T11:00:00+01:00",
                "interval": "3600",
                "validity": "1",
            },
        ]
        report, _, hourly = etl.validate_and_aggregate(
            cfg, sites, channels, measures, allow_empty_measures=True
        )
        self.assertEqual(report.status, "SKIPPED_EMPTY")
        self.assertEqual(report.rejected_measures_count, 2)
        self.assertEqual(hourly, [])

    def test_mocked_lyon_adapter_end_to_end(self):
        sites_csv = (
            "\ufeffgid;site_id;parent_site_id;fr_insee_code;xlong;ylat;external_ids;infrastructure_type;site_name;lon;lat\n"
            "s1;s1;s1;69381;4,8320;45,7578;;PEDESTRIAN;Lyon Bellecour;4,8320;45,7578\n"
        )
        channels_csv = (
            "\ufeffchannel_id;channel_provider_id;site_provider_id;site_id;mobility_type;comment;counter_transmission_type;publication_transmission_type;counter_type;direction;provider_direction_code;provider_direction_name;data_provider_name;temporality;started_at;ended_at;last_updated_at;time_step;provider_portal_url\n"
            "c1;c1;;s1;PEDESTRIAN;Bellecour;REMOTE;API;INFRARED;N;IN;IN;JCDecaux;PERMANENT;2024-01-01 00:00:00+01:00;;;3600;\n"
        )
        measures_json_p1 = json.dumps(
            {
                "next": "https://mock.local/page2",
                "values": [
                    {
                        "channel_id": "c1",
                        "counter_id": "cnt1",
                        "start_datetime": "2026-12-14 08:00:00+01:00",
                        "end_datetime": "2026-12-14 09:00:00+01:00",
                        "count": 120,
                    }
                ],
            }
        )
        measures_json_p2 = json.dumps(
            {
                "next": None,
                "values": [
                    {
                        "channel_id": "c1",
                        "counter_id": "cnt1",
                        "start_datetime": "2026-12-14 09:00:00+01:00",
                        "end_datetime": "2026-12-14 10:00:00+01:00",
                        "count": 180,
                    }
                ],
            }
        )

        def fake_http(url: str, timeout: int = 45, retries: int = 3) -> str:
            if "pvocomptagechannel" in url:
                return channels_csv
            if "pvocomptagesite" in url:
                return sites_csv
            if "mock.local/page2" in url:
                return measures_json_p2
            return measures_json_p1

        with tempfile.TemporaryDirectory() as tmpdir, mock.patch.object(
            etl, "http_get_text", side_effect=fake_http
        ):
            out = Path(tmpdir)
            report = etl.run_city_etl(
                city="lyon",
                start_date=dt.date(2026, 12, 14),
                end_date=dt.date(2026, 12, 14),
                out_dir=out,
                allowed_practices={"pedestrian"},
                allow_empty_measures=False,
            )
            self.assertEqual(report.status, "OK")
            self.assertEqual(report.hourly_rows_count, 2)
            self.assertTrue((out / "sites.csv").exists())
            self.assertTrue((out / "channels.csv").exists())
            self.assertTrue((out / "measures.csv").exists())
            self.assertTrue((out / "pg_hourly_counts.csv").exists())

    def test_mocked_rennes_adapter_skips_empty_safely(self):
        sites_payload = json.dumps(
            {
                "total_count": 1,
                "results": [
                    {
                        "id": "300031938",
                        "name": "Duguesclin 1",
                        "latitude": 48.109,
                        "longitude": -1.678,
                        "usertype": 7,
                        "interval": 15,
                        "type": "real",
                        "channels": json.dumps(
                            [
                                {"id": 353368643, "name": "Duguesclin 1 Piétons IN", "userType": 1, "sens": 1, "interval": 15},
                                {"id": 353368645, "name": "Duguesclin 1 Vélos IN", "userType": 2, "sens": 1, "interval": 15},
                            ]
                        ),
                    }
                ],
            }
        )
        empty_measures_csv = "date,isodate,counts,status,id,name,sens,counter,geo\n"

        def fake_http(url: str, timeout: int = 45, retries: int = 3) -> str:
            if "eco-counter-sites" in url:
                return sites_payload
            return empty_measures_csv

        with tempfile.TemporaryDirectory() as tmpdir, mock.patch.object(
            etl, "http_get_text", side_effect=fake_http
        ):
            out = Path(tmpdir)
            report = etl.run_city_etl(
                city="rennes",
                start_date=dt.date(2026, 12, 14),
                end_date=dt.date(2026, 12, 14),
                out_dir=out,
                allowed_practices={"pedestrian"},
                allow_empty_measures=True,
            )
            self.assertEqual(report.status, "SKIPPED_EMPTY")
            self.assertEqual(report.sites_count, 1)
            self.assertEqual(report.channels_count, 1)
            self.assertFalse((out / "pg_hourly_counts.csv").exists())

    def test_mocked_toulouse_adapter_directional_end_to_end(self):
        toulouse_csv = (
            "started_at,ended_at,street_name,direction,pedestrian_count,bike_count,car_count,heavy_vehicle_count,latitude,longitude,geo_point\n"
            "2025-05-10T12:00:00+00:00,2025-05-10T13:00:00+00:00,Rue Boulbonne,vers rue d'Astorg,120,4,0,0,43.600872,1.44800568,\"43.600872, 1.44800568\"\n"
            "2025-05-10T12:00:00+00:00,2025-05-10T13:00:00+00:00,Rue Boulbonne,vers rue de Metz,85,2,0,0,43.600872,1.44800568,\"43.600872, 1.44800568\"\n"
        )

        with tempfile.TemporaryDirectory() as tmpdir, mock.patch.object(
            etl, "http_get_text", return_value=toulouse_csv
        ):
            out = Path(tmpdir)
            report = etl.run_city_etl(
                city="toulouse",
                start_date=dt.date(2025, 5, 10),
                end_date=dt.date(2025, 5, 10),
                out_dir=out,
                allowed_practices={"pedestrian"},
                allow_empty_measures=False,
            )
            self.assertEqual(report.status, "OK")
            self.assertEqual(report.sites_count, 1)
            self.assertEqual(report.channels_count, 2)
            self.assertEqual(report.hourly_rows_count, 1)

            import csv
            with (out / "pg_sensors.csv").open(encoding="utf-8") as f:
                sensors = list(csv.DictReader(f))
            self.assertEqual(sensors[0]["direction_1"], "Rue d'Astorg")
            self.assertEqual(sensors[0]["direction_2"], "Rue de Metz")

            with (out / "pg_hourly_counts.csv").open(encoding="utf-8") as f:
                hourly = list(csv.DictReader(f))
            self.assertEqual(hourly[0]["hourday"], "14")  # 12:00 UTC -> 14:00 CEST
            self.assertEqual(hourly[0]["direction_1"], "120")
            self.assertEqual(hourly[0]["direction_2"], "85")
            self.assertEqual(hourly[0]["pedestriancount"], "205")


if __name__ == "__main__":
    unittest.main()
