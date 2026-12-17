export type QualityMode = "auto" | "high" | "eco";

export interface ResolvedQualityConfig {
  maxBuildings: number;
  maxTrees: number;
  shadowMapSize: number;
  shadowsEnabled: boolean;
  enableEdges: boolean;
  enablePenthouses: boolean;
  maxPedestriansScale: number;
  pedestrianTargetFps: number;
}

const STORAGE_KEY = "melbourne-3d-quality";

export const QUALITY_PRESETS: Record<"high" | "eco", ResolvedQualityConfig> = {
  high: {
    maxBuildings: 1700,
    maxTrees: 1200,
    shadowMapSize: 2048,
    shadowsEnabled: true,
    enableEdges: true,
    enablePenthouses: true,
    maxPedestriansScale: 1.0,
    pedestrianTargetFps: 60,
  },
  eco: {
    maxBuildings: 850,
    maxTrees: 450,
    shadowMapSize: 1024,
    shadowsEnabled: true,
    enableEdges: false,
    enablePenthouses: false,
    maxPedestriansScale: 0.5,
    pedestrianTargetFps: 30,
  },
};

export function getRecommendedStickmanPercent(mode: QualityMode): number {
  const cfg = resolveInitialQualityConfig(mode);
  return Math.round(cfg.maxPedestriansScale * 100);
}

export function resolveInitialQualityConfig(
  mode: QualityMode
): ResolvedQualityConfig {
  if (mode === "high") return { ...QUALITY_PRESETS.high };
  if (mode === "eco") return { ...QUALITY_PRESETS.eco };

  // "auto": start with high quality unless modest hardware / high DPR warrants 1024 shadow map
  const lowCores =
    typeof navigator !== "undefined" &&
    typeof navigator.hardwareConcurrency === "number" &&
    navigator.hardwareConcurrency <= 4;
  const highDpr =
    typeof window !== "undefined" &&
    typeof window.devicePixelRatio === "number" &&
    window.devicePixelRatio >= 2;

  return {
    ...QUALITY_PRESETS.high,
    shadowMapSize: lowCores || highDpr ? 1024 : 2048,
    maxPedestriansScale: lowCores || highDpr ? 0.5 : 1.0,
  };
}

export function loadSavedQualityMode(): QualityMode {
  if (typeof window === "undefined") return "auto";
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "auto" || raw === "high" || raw === "eco") return raw;
  } catch {
    // Ignore storage access restrictions
  }
  return "auto";
}

export function saveQualityMode(mode: QualityMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Ignore storage access restrictions
  }
}
