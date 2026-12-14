export type PeriodMode = "weekday" | "friday" | "weekend" | "event";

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
  period: PeriodMode;
  periodLabel: string;
  referenceDates: string[];
  totalCount: number;
  activeSensors: number;
  maxSensorCount: number;
  sensors: SensorTraffic[];
  updatedAt: string;
}
