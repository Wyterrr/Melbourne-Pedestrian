export type PeriodMode = "weekday" | "friday" | "weekend" | "event";

export type VisualizationMode = "sensors" | "heatmap" | "people";

export type ActiveModes = Record<VisualizationMode, boolean>;

export type PlaybackMode = "hourly" | "daily";

export interface SensorLocation {
  location_id: number;
  sensor_name: string;
  sensor_description: string;
  status: string;
  direction_1: string | null;
  direction_2: string | null;
  lat: number;
  lon: number;
}

export interface SensorTraffic extends SensorLocation {
  count: number;
  direction1Count: number;
  direction2Count: number;
  baselineCount: number;
  deltaPercent: number | null;
  rank: number;
}

export interface PedestrianMapResponse {
  hour: number;
  maxHour?: number;
  period: PeriodMode;
  periodLabel: string;
  date?: string;
  referenceDates: string[];
  totalCount: number;
  activeSensors: number;
  maxSensorCount: number;
  sensors: SensorTraffic[];
  updatedAt: string;
}

export interface PedestrianMetaResponse {
  minDate: string;
  maxDate: string;
  totalDays: number;
}

export interface SeriesSensorSample {
  c: number;
  d1: number;
  d2: number;
  b: number;
}

export interface PedestrianSeriesStep {
  key: string;
  date: string;
  hour: number;
  dayOfMonth: number;
  periodLabel: string;
  totalCount: number;
  activeSensors: number;
  maxSensorCount: number;
  counts: Record<number, SeriesSensorSample>;
}

export interface PedestrianSeriesResponse {
  mode: PlaybackMode;
  sensors: SensorLocation[];
  steps: PedestrianSeriesStep[];
}
