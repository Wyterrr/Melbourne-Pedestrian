import type { SensorCategory } from "@/lib/sensor-category";

export type { SensorCategory };

export type AnalyticsMode =
  | "recovery"
  | "profile"
  | "direction"
  | "timeline"
  | "nightlife"
  | "commute";

export interface AnalyticsSensorPoint {
  location_id: number;
  sensor_name: string;
  sensor_description: string;
  status: string;
  installation_date: string | null;
  direction_1: string | null;
  direction_2: string | null;
  lat: number;
  lon: number;
  metricValue: number | null;
  metricLabel: string;
  volumeAvg: number;
  secondaryValue: number | null;
  hasData: boolean;
  dir1Pct?: number | null;
  dir2Pct?: number | null;
  dir1Avg?: number | null;
  dir2Avg?: number | null;
  avg2019?: number | null;
  avgRecent?: number | null;
  avgWeekday?: number | null;
  avgWeekend?: number | null;
  yearAvg?: number | null;
  allTimeAvg?: number | null;
  matchedMonths?: number | null;
  coverage?: number | null;
  validDays?: number | null;
  bearingDeg?: number | null;
  dominantDirection?: string | null;
}

export interface NetworkYearPoint {
  year: number;
  activeSensors: number;
  avgPerSensor: number;
  totalCount: number;
  coverage: number;
  index: number | null;
  matchedSensors: number;
}

export interface AnalyticsKpis {
  headlineLabel: string;
  headlineValue: string;
  subLabel: string;
  sensorsWithMetric: number;
  totalSensors: number;
  positiveCount: number;
  negativeCount: number;
}

export interface AnalyticsMapResponse {
  mode: AnalyticsMode;
  year: number;
  hour: number;
  availableYears: number[];
  indexBaseYear: number | null;
  comparisonWindowLabel: string | null;
  methodologyNote: string;
  kpis: AnalyticsKpis;
  sensors: AnalyticsSensorPoint[];
  networkHistory: NetworkYearPoint[];
}

export interface HeatmapCell {
  isodow: number;
  hour: number;
  avgCount: number;
  avgDir1: number | null;
  avgDir2: number | null;
  observed?: boolean;
}

export interface SensorYearlyPoint {
  year: number;
  avgHourly: number;
  weekdayAvg: number | null;
  weekendAvg: number | null;
  totalCount: number;
  peakHourly: number;
  validDays: number;
  coverage: number;
}

export interface MonthlySeasonalityPoint {
  month: number;
  avgHourly: number;
  validYears: number;
}

export interface SensorHourlyDirectionPoint {
  hour: number;
  avgDir1: number;
  avgDir2: number;
  dir1Pct: number;
}

export interface SensorDetailAnalyticsResponse {
  sensor: {
    location_id: number;
    sensor_name: string;
    sensor_description: string;
    status: string;
    installation_date: string | null;
    direction_1: string | null;
    direction_2: string | null;
    lat: number;
    lon: number;
    category: SensorCategory;
  };
  summary: {
    firstDate: string | null;
    lastDate: string | null;
    validDays: number;
    totalAllTime: number;
    avgAllTime: number;
    avg2019: number | null;
    avgRecent: number | null;
    recoveryPct: number | null;
    recoveryMatchedMonths: number | null;
    recoveryWindowLabel: string | null;
    avgWeekday: number | null;
    avgWeekend: number | null;
    weekendDiffPct: number | null;
    nightSharePct: number | null;
    weekdayPeakHour: number | null;
    weekendPeakHour: number | null;
    recordDayDate: string | null;
    recordDayTotal: number | null;
  };
  yearlyHistory: SensorYearlyPoint[];
  monthlySeasonality: MonthlySeasonalityPoint[];
  heatmap: HeatmapCell[];
  hourlyDirection: SensorHourlyDirectionPoint[];
}
