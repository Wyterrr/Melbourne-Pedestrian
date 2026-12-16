export type SolarPhase = "day" | "golden" | "twilight" | "night";

export interface SolarPosition {
  altitudeDeg: number;
  azimuthDeg: number;
  compassLabel: string;
  directionVector: { x: number; y: number; z: number };
  enuDirectionVector: { x: number; y: number; z: number };
  phase: SolarPhase;
  phaseLabel: string;
  nightFactor: number;
  goldenFactor: number;
  occupancyFactor: number;
  sunColorHex: string;
  sunIntensity: number;
  ambientSkyHex: string;
  ambientGroundHex: string;
  ambientIntensity: number;
  shadowOpacity: number;
  skyColorHex: string;
  horizonColorHex: string;
  fogColorHex: string;
  sunriseHourLocal: number | null;
  sunsetHourLocal: number | null;
  solarNoonHourLocal: number;
  localHourFloat: number;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const SUNRISE_ALT_DEG = -0.833;

function normalizeDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function computeOccupancyFactor(localHourFloat: number): number {
  const h = ((localHourFloat % 24) + 24) % 24;
  if (h >= 18.5 && h < 21.5) return 0.78;
  if (h >= 21.5 && h < 23.0) {
    return 0.78 - 0.3 * smoothstep01(21.5, 23.0, h);
  }
  if (h >= 23.0) {
    return 0.48 - 0.15 * smoothstep01(23.0, 24.0, h);
  }
  if (h < 1.0) {
    return 0.33 - 0.15 * smoothstep01(0.0, 1.0, h);
  }
  if (h < 4.5) return 0.18;
  if (h < 6.5) {
    return 0.18 + 0.37 * smoothstep01(4.5, 6.5, h);
  }
  if (h < 9.0) {
    return 0.55 - 0.33 * smoothstep01(6.5, 9.0, h);
  }
  if (h < 16.5) return 0.22;
  return 0.22 + 0.56 * smoothstep01(16.5, 18.5, h);
}

function lerpColorHex(hexA: string, hexB: string, t: number): string {
  const k = clamp01(t);
  const a = parseInt(hexA.slice(1), 16);
  const b = parseInt(hexB.slice(1), 16);
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const br = (b >> 16) & 255;
  const bg = (b >> 8) & 255;
  const bb = b & 255;
  const r = Math.round(ar + (br - ar) * k);
  const g = Math.round(ag + (bg - ag) * k);
  const bl = Math.round(ab + (bb - ab) * k);
  return `#${((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)}`;
}

function getWallClockAsUtcMs(utcMs: number, timeZone: string): number {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(new Date(utcMs));
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const hourVal = Number(map.hour) === 24 ? 0 : Number(map.hour);
  return Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    hourVal,
    Number(map.minute),
    Number(map.second)
  );
}

/**
 * Convertit une date (YYYY-MM-DD) et une heure décimale locale dans le fuseau IANA
 * de la ville (ex. Europe/Paris ou Australia/Melbourne) vers l'instant UTC réel.
 */
export function getUtcDateForCityLocalTime(
  dateStr: string,
  hourFloat: number,
  timeZone: string
): Date {
  const [yStr, mStr, dStr] = dateStr.split("-");
  const y = Number(yStr) || 2026;
  const m = Number(mStr) || 1;
  const d = Number(dStr) || 1;

  const clampedH = Math.max(0, Math.min(23.999, hourFloat));
  const totalSec = Math.round(clampedH * 3600);
  const hh = Math.floor(totalSec / 3600);
  const mm = Math.floor((totalSec % 3600) / 60);
  const ss = totalSec % 60;

  const targetWallMs = Date.UTC(y, m - 1, d, hh, mm, ss);
  let utcGuess = targetWallMs;
  for (let i = 0; i < 2; i++) {
    const wallAtGuess = getWallClockAsUtcMs(utcGuess, timeZone);
    utcGuess += targetWallMs - wallAtGuess;
  }
  return new Date(utcGuess);
}

function computeRawSolarAngles(
  utcDate: Date,
  lat: number,
  lon: number
): { altitudeDeg: number; azimuthDeg: number } {
  const jd = utcDate.getTime() / 86_400_000 + 2_440_587.5;
  const n = jd - 2_451_545.0;

  const meanLon = normalizeDeg(280.46 + 0.9856474 * n);
  const meanAnomaly = normalizeDeg(357.528 + 0.9856003 * n) * DEG_TO_RAD;
  const eclipticLon =
    (meanLon + 1.915 * Math.sin(meanAnomaly) + 0.02 * Math.sin(2 * meanAnomaly)) *
    DEG_TO_RAD;
  const obliquity = (23.439 - 0.0000004 * n) * DEG_TO_RAD;

  const sinDecl = Math.sin(obliquity) * Math.sin(eclipticLon);
  const decl = Math.asin(sinDecl);
  const cosDecl = Math.cos(decl);
  const ra = Math.atan2(
    Math.cos(obliquity) * Math.sin(eclipticLon),
    Math.cos(eclipticLon)
  );

  const gmstDeg = normalizeDeg(280.46061837 + 360.98564736629 * n);
  const lstRad = (gmstDeg + lon) * DEG_TO_RAD;
  const ha = lstRad - ra;

  const latRad = lat * DEG_TO_RAD;
  const sinAlt =
    Math.sin(latRad) * sinDecl + Math.cos(latRad) * cosDecl * Math.cos(ha);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));

  // Azimuth clockwise from True North (0°=N, 90°=E, 180°=S, 270°=W)
  const azEast = -cosDecl * Math.sin(ha);
  const azNorth =
    (sinDecl - Math.sin(latRad) * sinAlt) / Math.max(1e-6, Math.cos(latRad));
  const azimuthDeg = normalizeDeg(Math.atan2(azEast, azNorth) * RAD_TO_DEG);

  return {
    altitudeDeg: alt * RAD_TO_DEG,
    azimuthDeg,
  };
}

function getCompassLabel(azimuthDeg: number): string {
  const dirs = ["N", "NE", "E", "SE", "S", "SO", "O", "NO"];
  return dirs[Math.round(azimuthDeg / 45) % 8];
}

function computeDailySunEvents(
  dateStr: string,
  lat: number,
  lon: number,
  timeZone: string
): {
  sunriseHourLocal: number | null;
  sunsetHourLocal: number | null;
  solarNoonHourLocal: number;
} {
  let prevH = 0;
  let prevAlt = computeRawSolarAngles(
    getUtcDateForCityLocalTime(dateStr, 0, timeZone),
    lat,
    lon
  ).altitudeDeg;

  let sunriseHourLocal: number | null = null;
  let sunsetHourLocal: number | null = null;
  let maxAlt = prevAlt;
  let solarNoonHourLocal = 12;

  for (let step = 1; step <= 96; step++) {
    const h = step * 0.25;
    const alt = computeRawSolarAngles(
      getUtcDateForCityLocalTime(dateStr, h, timeZone),
      lat,
      lon
    ).altitudeDeg;

    if (alt > maxAlt) {
      maxAlt = alt;
      solarNoonHourLocal = h;
    }

    if (
      sunriseHourLocal === null &&
      prevAlt < SUNRISE_ALT_DEG &&
      alt >= SUNRISE_ALT_DEG
    ) {
      const frac = (SUNRISE_ALT_DEG - prevAlt) / Math.max(1e-4, alt - prevAlt);
      sunriseHourLocal = prevH + frac * 0.25;
    }
    if (
      sunsetHourLocal === null &&
      prevAlt >= SUNRISE_ALT_DEG &&
      alt < SUNRISE_ALT_DEG
    ) {
      const frac = (prevAlt - SUNRISE_ALT_DEG) / Math.max(1e-4, prevAlt - alt);
      sunsetHourLocal = prevH + frac * 0.25;
    }

    prevH = h;
    prevAlt = alt;
  }

  return { sunriseHourLocal, sunsetHourLocal, solarNoonHourLocal };
}

export function formatHourDecimalFr(hourFloat: number | null): string {
  if (hourFloat === null || !Number.isFinite(hourFloat)) return "—";
  const normalized = ((hourFloat % 24) + 24) % 24;
  const totalMin = Math.round(normalized * 60);
  const hh = Math.floor(totalMin / 60) % 24;
  const mm = totalMin % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export function computeSolarPosition(params: {
  date: string;
  hour: number;
  lat: number;
  lon: number;
  timeZone: string;
}): SolarPosition {
  const { date, hour, lat, lon, timeZone } = params;
  const utcDate = getUtcDateForCityLocalTime(date, hour, timeZone);
  const { altitudeDeg, azimuthDeg } = computeRawSolarAngles(utcDate, lat, lon);

  const altRad = altitudeDeg * DEG_TO_RAD;
  const azRad = azimuthDeg * DEG_TO_RAD;

  // MapLibre Mercator local space: +X = East, -Y = North (+Y = South), +Z = Up
  const directionVector = {
    x: Math.cos(altRad) * Math.sin(azRad),
    y: -Math.cos(altRad) * Math.cos(azRad),
    z: Math.sin(altRad),
  };

  // Right-handed ENU space (+X = East, +Y = North, +Z = Up)
  const enuDirectionVector = {
    x: Math.cos(altRad) * Math.sin(azRad),
    y: Math.cos(altRad) * Math.cos(azRad),
    z: Math.sin(altRad),
  };

  const nightFactor = 1 - smoothstep01(-5, 8, altitudeDeg);
  const goldenFactor =
    smoothstep01(-4, 4, altitudeDeg) * (1 - smoothstep01(4, 16, altitudeDeg));
  const occupancyFactor = computeOccupancyFactor(hour);

  let phase: SolarPhase;
  let phaseLabel: string;
  if (altitudeDeg >= 16) {
    phase = "day";
    phaseLabel = "Plein jour";
  } else if (altitudeDeg >= -1) {
    phase = "golden";
    phaseLabel = hour < 12 ? "Aube dorée" : "Heure dorée";
  } else if (altitudeDeg >= -7) {
    phase = "twilight";
    phaseLabel = "Crépuscule";
  } else {
    phase = "night";
    phaseLabel = "Nuit";
  }

  // Palette dynamique naturelle du soleil, du ciel et de l'ambiance 3D
  let sunColorHex = "#fffdf6";
  let sunIntensity = 1.65;
  let ambientSkyHex = "#eef5fc";
  let ambientGroundHex = "#cfd6df";
  let ambientIntensity = 1.65;
  let shadowOpacity = 0.34;
  let skyColorHex = "#8ec0ec";
  let horizonColorHex = "#dce8f2";
  let fogColorHex = "#e5e6e1";

  if (altitudeDeg >= 24) {
    const t = clamp01((altitudeDeg - 24) / 40);
    sunColorHex = lerpColorHex("#fff3d9", "#fffdf6", t);
    sunIntensity = 1.55 + 0.32 * t;
    ambientSkyHex = lerpColorHex("#dcebfa", "#eaf3fc", t);
    ambientGroundHex = lerpColorHex("#c9d1db", "#d5dce4", t);
    ambientIntensity = 1.55 + 0.25 * t;
    shadowOpacity = 0.33 + 0.06 * t;
    skyColorHex = lerpColorHex("#a6cdf0", "#7fb8ea", t);
    horizonColorHex = lerpColorHex("#ece9e0", "#dfeaf2", t);
    fogColorHex = lerpColorHex("#eae8e1", "#e4e8ec", t);
  } else if (altitudeDeg >= 0) {
    const t = clamp01(altitudeDeg / 24);
    sunColorHex = lerpColorHex("#ff964f", "#fff3d9", t);
    sunIntensity = 1.1 + 0.45 * t;
    ambientSkyHex = lerpColorHex("#ffcfa8", "#dcebfa", t);
    ambientGroundHex = lerpColorHex("#b8c3d1", "#c9d1db", t);
    ambientIntensity = 1.15 + 0.4 * t;
    shadowOpacity = 0.44 - 0.11 * t;
    skyColorHex = lerpColorHex("#cc8c74", "#a6cdf0", t);
    horizonColorHex = lerpColorHex("#f4bd8d", "#ece9e0", t);
    fogColorHex = lerpColorHex("#e6cab8", "#eae8e1", t);
  } else if (altitudeDeg >= -8) {
    const t = clamp01((altitudeDeg + 8) / 8);
    sunColorHex = lerpColorHex("#475569", "#ff964f", t);
    sunIntensity = 0.18 + 0.92 * t;
    ambientSkyHex = lerpColorHex("#516888", "#ffcfa8", t);
    ambientGroundHex = lerpColorHex("#334155", "#b8c3d1", t);
    ambientIntensity = 0.8 + 0.35 * t;
    shadowOpacity = 0.05 + 0.39 * t;
    skyColorHex = lerpColorHex("#0f1a33", "#cc8c74", t);
    horizonColorHex = lerpColorHex("#1e2e4d", "#f4bd8d", t);
    fogColorHex = lerpColorHex("#141e33", "#e6cab8", t);
  } else {
    sunColorHex = "#64748b";
    sunIntensity = 0.22;
    ambientSkyHex = "#4f6587";
    ambientGroundHex = "#243044";
    ambientIntensity = 0.82;
    shadowOpacity = 0.04;
    skyColorHex = "#091124";
    horizonColorHex = "#1a2845";
    fogColorHex = "#0f172a";
  }

  const events = computeDailySunEvents(date, lat, lon, timeZone);

  return {
    altitudeDeg,
    azimuthDeg,
    compassLabel: getCompassLabel(azimuthDeg),
    directionVector,
    enuDirectionVector,
    phase,
    phaseLabel,
    nightFactor,
    goldenFactor,
    occupancyFactor,
    sunColorHex,
    sunIntensity,
    ambientSkyHex,
    ambientGroundHex,
    ambientIntensity,
    shadowOpacity,
    skyColorHex,
    horizonColorHex,
    fogColorHex,
    sunriseHourLocal: events.sunriseHourLocal,
    sunsetHourLocal: events.sunsetHourLocal,
    solarNoonHourLocal: events.solarNoonHourLocal,
    localHourFloat: hour,
  };
}
