import type {
  PedestrianMapResponse,
  PeriodMode,
  SensorLocation,
  SensorTraffic,
} from "@/types/pedestrian";

const CBD_SENSORS: SensorLocation[] = [
  {
    location_id: 1,
    sensor_name: "Bou292_T",
    sensor_description: "Bourke St Mall",
    status: "A",
    direction_1: "East",
    direction_2: "West",
    lat: -37.813494,
    lon: 144.965153,
    category: "other",
  },
  {
    location_id: 4,
    sensor_name: "Swa123_T",
    sensor_description: "Swanston St (Town Hall)",
    status: "A",
    direction_1: "North",
    direction_2: "South",
    lat: -37.81488,
    lon: 144.966088,
    category: "other",
  },
  {
    location_id: 41,
    sensor_name: "Swa31",
    sensor_description: "Flinders St Station",
    status: "A",
    direction_1: "North",
    direction_2: "South",
    lat: -37.817946,
    lon: 144.967123,
    category: "office",
  },
  {
    location_id: 3,
    sensor_name: "Swa295_T",
    sensor_description: "Melbourne Central",
    status: "A",
    direction_1: "North",
    direction_2: "South",
    lat: -37.811015,
    lon: 144.964295,
    category: "other",
  },
  {
    location_id: 5,
    sensor_name: "PriNW_T",
    sensor_description: "Princes Bridge",
    status: "A",
    direction_1: "North",
    direction_2: "South",
    lat: -37.818742,
    lon: 144.967877,
    category: "leisure",
  },
  {
    location_id: 35,
    sensor_name: "SouthB_T",
    sensor_description: "Southbank Promenade",
    status: "A",
    direction_1: "East",
    direction_2: "West",
    lat: -37.820178,
    lon: 144.965089,
    category: "leisure",
  },
  {
    location_id: 69,
    sensor_name: "FLDegC_T",
    sensor_description: "Flinders St & Degraves St",
    status: "A",
    direction_1: "East",
    direction_2: "West",
    lat: -37.816872,
    lon: 144.965591,
    category: "office",
  },
  {
    location_id: 136,
    sensor_name: "BirFed1120_T",
    sensor_description: "Federation Square",
    status: "A",
    direction_1: "East",
    direction_2: "West",
    lat: -37.818414,
    lon: 144.973579,
    category: "leisure",
  },
  {
    location_id: 66,
    sensor_name: "QVN_T",
    sensor_description: "QV Melbourne (Lonsdale St)",
    status: "A",
    direction_1: "East",
    direction_2: "West",
    lat: -37.810578,
    lon: 144.964443,
    category: "leisure",
  },
  {
    location_id: 184,
    sensor_name: "Eli124_T",
    sensor_description: "Elizabeth St & Collins St",
    status: "A",
    direction_1: "North",
    direction_2: "South",
    lat: -37.815654,
    lon: 144.963974,
    category: "office",
  },
  {
    location_id: 22,
    sensor_name: "Col270_T",
    sensor_description: "Collins St (Block Arcade)",
    status: "A",
    direction_1: "East",
    direction_2: "West",
    lat: -37.815295,
    lon: 144.964962,
    category: "office",
  },
  {
    location_id: 18,
    sensor_name: "LitBou_T",
    sensor_description: "Chinatown (Little Bourke St)",
    status: "A",
    direction_1: "East",
    direction_2: "West",
    lat: -37.811857,
    lon: 144.968097,
    category: "leisure",
  },
  {
    location_id: 11,
    sensor_name: "StaLib_T",
    sensor_description: "State Library Victoria",
    status: "A",
    direction_1: "North",
    direction_2: "South",
    lat: -37.809889,
    lon: 144.964695,
    category: "other",
  },
  {
    location_id: 29,
    sensor_name: "EliBou_T",
    sensor_description: "Elizabeth St & Bourke St",
    status: "A",
    direction_1: "North",
    direction_2: "South",
    lat: -37.813982,
    lon: 144.963175,
    category: "office",
  },
  {
    location_id: 45,
    sensor_name: "RusCol_T",
    sensor_description: "Russell St & Collins St",
    status: "A",
    direction_1: "North",
    direction_2: "South",
    lat: -37.814346,
    lon: 144.968716,
    category: "office",
  },
];

const SENSOR_BASE_PEAK: Record<number, number> = {
  1: 5650, // Bourke St Mall
  4: 4850, // Swanston St
  41: 4320, // Flinders St Station
  3: 3780, // Melbourne Central
  5: 2940, // Princes Bridge
  35: 2680, // Southbank Promenade
  69: 3120, // Flinders & Degraves
  136: 2490, // Federation Square
  66: 2890, // QV Melbourne
  184: 3050, // Elizabeth & Collins
  22: 2740, // Collins St
  18: 2310, // Chinatown
  11: 2150, // State Library
  29: 2980, // Elizabeth & Bourke
  45: 1940, // Russell & Collins
};

// Normalized hourly activity curve (0..23)
const HOURLY_CURVE = [
  0.08, 0.05, 0.04, 0.03, 0.04, 0.09, 0.22, 0.48, 0.76, 0.72, 0.78, 0.89,
  1.0, 0.96, 0.91, 0.88, 0.94, 0.99, 0.87, 0.71, 0.56, 0.42, 0.29, 0.17,
];

const PERIOD_MULTIPLIER: Record<PeriodMode, number> = {
  weekday: 1.0,
  friday: 1.14,
  weekend: 0.92,
  event: 1.32,
};

const PERIOD_LABELS: Record<PeriodMode, string> = {
  weekday: "Semaine",
  friday: "Vendredi",
  weekend: "Weekend",
  event: "Événement",
};

export function getMockPedestrianData(
  hour: number,
  period: PeriodMode
): PedestrianMapResponse {
  const clampedHour = Math.max(0, Math.min(23, Math.floor(hour)));
  const curve = HOURLY_CURVE[clampedHour] ?? 0.5;
  const periodMult = PERIOD_MULTIPLIER[period];

  const unsorted: SensorTraffic[] = CBD_SENSORS.map((loc) => {
    const basePeak = SENSOR_BASE_PEAK[loc.location_id] ?? 2000;
    const baselineCount = Math.round(basePeak * curve);

    // Slight realistic variation by sensor type (e.g. Southbank/FedSq busier on weekends/evenings)
    const leisureBoost =
      (period === "weekend" || period === "event") &&
      [5, 35, 136, 18].includes(loc.location_id)
        ? 1.24
        : 1.0;

    const count = Math.round(baselineCount * periodMult * leisureBoost);
    const dirRatio = 0.46 + ((loc.location_id * 7 + clampedHour) % 13) * 0.01;
    const direction1Count = Math.round(count * dirRatio);
    const direction2Count = Math.max(0, count - direction1Count);

    const deltaPercent =
      period === "weekday" || baselineCount === 0
        ? null
        : Math.round(((count - baselineCount) / baselineCount) * 100);

    return {
      ...loc,
      count,
      direction1Count,
      direction2Count,
      baselineCount,
      deltaPercent,
      rank: 0,
    };
  });

  unsorted.sort((a, b) => b.count - a.count);
  const sensors = unsorted.map((s, idx) => ({ ...s, rank: idx + 1 }));

  const totalCount = sensors.reduce((sum, s) => sum + s.count, 0);
  const maxSensorCount = sensors[0]?.count ?? 0;

  return {
    hour: clampedHour,
    period,
    periodLabel: PERIOD_LABELS[period],
    referenceDates: [],
    totalCount,
    activeSensors: sensors.length,
    maxSensorCount,
    sensors,
    updatedAt: "2026-12-14T15:00:00Z",
  };
}
