import type { CityId } from "@/lib/cities";
import type { SensorCategory } from "@/lib/sensor-category";
import type {
  HeatmapCell,
  MonthlySeasonalityPoint,
  NetworkYearPoint,
} from "@/types/analytics";

export type ReportDepth = "longitudinal" | "seasonal" | "snapshot";

export interface ReportScope {
  city: CityId;
  cityName: string;
  country: string;
  dataSourceLabel: string;
  timeZone: string;
  generatedAt: string;
  installedSensors: number;
  activeSensors: number;
  silentSensors: number;
  directionalSensors: number;
  rawRows: number;
  validSensorDays: number;
  invalidSensorDays: number;
  validDayRatePct: number;
  firstDate: string | null;
  lastDate: string | null;
  distinctCalendarDays: number;
  validCalendarDays: number;
  incompleteCalendarDays: number;
  hemisphere: "north" | "south";
  yearsCovered: number;
  depth: ReportDepth;
  depthLabel: string;
  hasLongitudinalHistory: boolean;
  hasWeekendData: boolean;
  hasBaseline2019: boolean;
}

export interface ReportHeadlineKpis {
  avgHourlyPerSensor: number;
  medianHourlyPerSensor: number;
  p90HourlyPerSensor: number;
  estimatedDailyNetworkVolume: number;
  totalRecordedPassages: number;
  gini: number;
  giniQualification: string;
  top20PctSharePct: number;
  top5SharePct: number;
  peakHour: number | null;
  peakHourAvg: number;
  troughHour: number | null;
  troughHourAvg: number;
  peakToTroughRatio: number | null;
  nightSharePct: number | null;
  networkRecoveryPct: number | null;
  recoveryMatchedSensors: number;
  comparisonWindowLabel: string | null;
  latestChainedIndex: number | null;
  indexBaseYear: number | null;
  weekendDiffPct: number | null;
  allTimePeakHourly: number | null;
  allTimePeakSensor: string | null;
  allTimePeakYear: number | null;
}

export interface ReportFinding {
  id: string;
  category: string;
  severity: "insight" | "positive" | "warning" | "neutral";
  title: string;
  detail: string;
}

export interface ReportSensorRow {
  location_id: number;
  sensor_name: string;
  sensor_description: string;
  displayName: string;
  disambiguator: string | null;
  status: string;
  lat: number;
  lon: number;
  category: SensorCategory;
  direction_1: string | null;
  direction_2: string | null;
  rank: number | null;
  avgHourly: number;
  avgRecent: number | null;
  avgWeekday: number | null;
  avgWeekend: number | null;
  weekendDiffPct: number | null;
  recoveryPct: number | null;
  recoveryMatchedMonths: number | null;
  shareOfNetworkPct: number;
  cumulativeSharePct: number;
  tier: "top20" | "mid" | "low" | "silent";
  validDays: number;
  recordDayDate: string | null;
  recordDayTotal: number | null;
  peakHourly: number | null;
  nightSharePct: number | null;
  dir1Avg: number | null;
  dir2Avg: number | null;
  dir1Pct: number | null;
  dominantDirection: string | null;
  peakHour: number | null;
  hourlyProfile24: number[];
  vsMedianRatio: number | null;
}

export interface ReportHourlyPoint {
  hour: number;
  avgAll: number;
  weekdayAvg: number | null;
  weekendAvg: number | null;
  p25: number;
  p50: number;
  p75: number;
}

export interface ReportTimeBand {
  id: string;
  label: string;
  hoursLabel: string;
  sharePct: number;
  avgHourly: number;
}

export interface ReportDowPoint {
  isodow: number;
  label: string;
  observed: boolean;
  sensorDays: number;
  avgDailyPerSensor: number | null;
}

export interface ReportDailyPoint {
  date: string;
  isodow: number;
  totalVolume: number;
  activeSensors: number;
  avgHourlyPerSensor: number;
  validDayRatePct: number;
  isIncomplete: boolean;
}

export interface ReportArchetypeSensor {
  role: "calm" | "typical" | "major";
  label: string;
  quantileLabel: string;
  location_id: number;
  sensor_description: string;
  avgHourly: number;
}

export interface ReportRecommendation {
  id: string;
  theme: string;
  priority: "high" | "medium" | "info";
  title: string;
  detail: string;
}

export interface ReportMoverRow {
  location_id: number;
  sensor_description: string;
  avgHourly: number;
  recoveryPct: number;
  matchedMonths: number;
}

export interface ReportExecutiveBrief {
  headline: string;
  paragraphs: string[];
  takeaways: {
    spatial: string;
    temporal: string;
    distribution: string;
    benchmark: string;
  };
}

export interface ReportPeriodStage {
  id: string;
  label: string;
  yearsLabel: string;
  avgHourly: number;
  weekdayAvg: number | null;
  weekendAvg: number | null;
  indexAvg: number | null;
}

export interface ReportQuantiles {
  min: number;
  p10: number;
  p25: number;
  median: number;
  mean: number;
  p75: number;
  p90: number;
  max: number;
  skewnessRatio: number;
}

export interface ReportHistogramBin {
  label: string;
  min: number;
  max: number;
  count: number;
}

export interface ReportLorenzPoint {
  sensorPct: number;
  volumePct: number;
  sensorCount: number;
}

export interface ReportSegmentRow {
  id: string;
  label: string;
  color: string;
  sensorCount: number;
  sensorSharePct: number;
  volumeSharePct: number;
  avgHourly: number;
}

export interface ReportCityBenchmarkRow {
  cityId: CityId;
  name: string;
  country: string;
  installedSensors: number;
  activeSensors: number;
  activeRatePct: number;
  rawRows: number;
  distinctDays: number;
  firstDate: string | null;
  lastDate: string | null;
  avgHourly: number;
  medianHourly: number;
  peakHourly: number;
  top20SharePct: number;
  gini: number;
  nightSharePct: number | null;
  peakHour: number | null;
  comparabilityNote: string;
}

export interface ReportConfidenceCriterion {
  id: string;
  label: string;
  score: number;
  max: number;
  detail: string;
}

export interface ReportDataConfidence {
  score: number;
  level: "high" | "medium" | "limited";
  label: string;
  summary: string;
  criteria: ReportConfidenceCriterion[];
}

export interface ReportDataQuality {
  rawRows: number;
  validSensorDays: number;
  invalidSensorDays: number;
  validDayRatePct: number;
  partialValidDays20to23h: number;
  partialValidRatePct: number;
  activeSensorRatePct: number;
  directionalSensorRatePct: number;
  silentSensors: {
    location_id: number;
    sensor_name: string;
    sensor_description: string;
    status: string;
  }[];
  lastEtlStatus: string | null;
  lastEtlAt: string | null;
  lastEtlRows: number | null;
  lastEtlWarning: string | null;
  confidence: ReportDataConfidence;
}

export interface CityReportResponse {
  scope: ReportScope;
  kpis: ReportHeadlineKpis;
  brief: ReportExecutiveBrief;
  findings: ReportFinding[];
  recommendations: ReportRecommendation[];
  sensors: ReportSensorRow[];
  temporal: {
    hourlyProfile: ReportHourlyPoint[];
    timeBands: ReportTimeBand[];
    dayOfWeekProfile: ReportDowPoint[];
    heatmap7x24: HeatmapCell[];
    recentDailySeries: ReportDailyPoint[];
    networkHistory: NetworkYearPoint[];
    monthlySeasonality: MonthlySeasonalityPoint[];
    periodComparison: ReportPeriodStage[];
  };
  distribution: {
    quantiles: ReportQuantiles;
    histogram: ReportHistogramBin[];
    paretoCurve: ReportLorenzPoint[];
    segments: ReportSegmentRow[];
    segmentationBasis: "usage" | "peak_hour" | "volume_tier";
    archetypes: ReportArchetypeSensor[];
    topGainers2019: ReportMoverRow[];
    topDecliners2019: ReportMoverRow[];
  };
  crossCityBenchmark: ReportCityBenchmarkRow[];
  dataQuality: ReportDataQuality;
  methodology: string[];
}
