import type { CityId } from "@/lib/cities";
import type { SensorCategory } from "@/lib/sensor-category";

export type { CityId, SensorCategory };

export type PeriodMode = "weekday" | "friday" | "weekend" | "event";

export type VisualizationMode = "sensors" | "heatmap" | "people";

export type ActiveModes = Record<VisualizationMode, boolean>;

export type PlaybackMode = "hourly" | "daily" | "yearly";

export interface SensorLocation {
  location_id: number;
  sensor_name: string;
  sensor_description: string;
  status: string;
  direction_1: string | null;
  direction_2: string | null;
  lat: number;
  lon: number;
  category: SensorCategory;
}

export interface SensorTraffic extends SensorLocation {
  count: number;
  direction1Count: number;
  direction2Count: number;
  baselineCount: number;
  deltaPercent: number | null;
  rank: number;
}

export interface HourlyProfilePoint {
  hour: number;
  total: number;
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
  hourlyProfile?: HourlyProfilePoint[];
  updatedAt: string;
}

export interface FocusSensorMeta {
  location_id: number;
  sensor_name: string;
  lat: number;
  lon: number;
}

export interface PedestrianMetaResponse {
  city?: CityId;
  hasData?: boolean;
  minDate: string;
  maxDate: string;
  totalDays: number;
  defaultDate?: string;
  defaultHour?: number;
  focusSensor?: FocusSensorMeta | null;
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
  monthOfYear?: number;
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
