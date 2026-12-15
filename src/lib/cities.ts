export type CityId = "melbourne" | "lyon" | "toulouse" | "rennes";

export interface CityViewPreset {
  center: [number, number];
  zoom: number;
  pitch: number;
  bearing: number;
}

export interface CityConfig {
  id: CityId;
  name: string;
  country: string;
  shortLabel: string;
  timeZone: string;
  viewLabel3D: string;
  viewLabel2D: string;
  resetTitle: string;
  dataSourceLabel: string;
  view: CityViewPreset;
}

export interface CityAvailability extends CityConfig {
  sensorsCount: number;
  rowsCount: number;
  minDate: string | null;
  maxDate: string | null;
  lastEtlStatus: string | null;
  lastEtlAt: string | null;
  lastEtlWarning: string | null;
}

export const DEFAULT_CITY_ID: CityId = "melbourne";

export const CITIES: Record<CityId, CityConfig> = {
  melbourne: {
    id: "melbourne",
    name: "Melbourne",
    country: "Australie",
    shortLabel: "MELBOURNE",
    timeZone: "Australia/Melbourne",
    viewLabel3D: "Vue CBD 3D",
    viewLabel2D: "Vue CBD 2D",
    resetTitle: "Recentrer sur Melbourne CBD",
    dataSourceLabel: "City of Melbourne Open Data",
    view: {
      center: [144.9655, -37.8165],
      zoom: 15.8,
      pitch: 56,
      bearing: -22,
    },
  },
  lyon: {
    id: "lyon",
    name: "Lyon",
    country: "France",
    shortLabel: "LYON",
    timeZone: "Europe/Paris",
    viewLabel3D: "Vue Presqu'île 3D",
    viewLabel2D: "Vue Presqu'île 2D",
    resetTitle: "Recentrer sur Lyon Presqu'île",
    dataSourceLabel: "DataGrandLyon · Schéma national",
    view: {
      center: [4.8357, 45.764],
      zoom: 15.6,
      pitch: 56,
      bearing: -16,
    },
  },
  toulouse: {
    id: "toulouse",
    name: "Toulouse",
    country: "France",
    shortLabel: "TOULOUSE",
    timeZone: "Europe/Paris",
    viewLabel3D: "Vue Capitole 3D",
    viewLabel2D: "Vue Capitole 2D",
    resetTitle: "Recentrer sur Toulouse Capitole",
    dataSourceLabel: "Toulouse Métropole · Schéma national",
    view: {
      center: [1.4442, 43.6045],
      zoom: 15.8,
      pitch: 56,
      bearing: -14,
    },
  },
  rennes: {
    id: "rennes",
    name: "Rennes",
    country: "France",
    shortLabel: "RENNES",
    timeZone: "Europe/Paris",
    viewLabel3D: "Vue Centre 3D",
    viewLabel2D: "Vue Centre 2D",
    resetTitle: "Recentrer sur Rennes Centre",
    dataSourceLabel: "Rennes Métropole · Schéma national",
    view: {
      center: [-1.6795, 48.111],
      zoom: 15.8,
      pitch: 56,
      bearing: -12,
    },
  },
};

export const CITY_ORDER: CityId[] = ["melbourne", "lyon", "toulouse"];

export function resolveCityId(raw: string | null | undefined): CityId {
  if (raw && raw in CITIES) {
    return raw as CityId;
  }
  return DEFAULT_CITY_ID;
}

export function getCityConfig(city: CityId): CityConfig {
  return CITIES[city] ?? CITIES[DEFAULT_CITY_ID];
}
