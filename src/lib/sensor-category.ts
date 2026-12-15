export type SensorCategory = "office" | "leisure" | "other";

export interface SensorCategoryMeta {
  id: SensorCategory;
  label: string;
  description: string;
  color: string;
  badgeClass: string;
  dotClass: string;
}

export const SENSOR_CATEGORY_ORDER: SensorCategory[] = [
  "office",
  "leisure",
  "other",
];

export const SENSOR_CATEGORIES: Record<SensorCategory, SensorCategoryMeta> = {
  office: {
    id: "office",
    label: "Bureaux",
    description: "Dominante semaine (≤ -10% le week-end)",
    color: "#2563eb",
    badgeClass: "bg-blue-50 text-blue-700 border-blue-200",
    dotClass: "bg-blue-600",
  },
  leisure: {
    id: "leisure",
    label: "Loisirs",
    description: "Dominante week-end (≥ +10% le week-end)",
    color: "#7c3aed",
    badgeClass: "bg-violet-50 text-violet-700 border-violet-200",
    dotClass: "bg-violet-600",
  },
  other: {
    id: "other",
    label: "Autres",
    description: "Mixte / transit équilibré",
    color: "#d97706",
    badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
    dotClass: "bg-amber-600",
  },
};

/**
 * Classifies a sensor by comparing weekend vs weekday pedestrian volume:
 * - office: noticeably busier on weekdays (<= -10% on weekends)
 * - leisure: noticeably busier on weekends (>= +10% on weekends)
 * - other: balanced / mixed / missing breakdown
 */
export function classifySensorCategory(
  avgWeekday: number | null | undefined,
  avgWeekend: number | null | undefined
): SensorCategory {
  if (
    avgWeekday == null ||
    avgWeekend == null ||
    !Number.isFinite(avgWeekday) ||
    !Number.isFinite(avgWeekend) ||
    avgWeekday <= 0
  ) {
    return "other";
  }

  const diffPct = ((avgWeekend - avgWeekday) / avgWeekday) * 100;
  if (diffPct <= -10) return "office";
  if (diffPct >= 10) return "leisure";
  return "other";
}

export function getSensorCategoryMeta(
  category: SensorCategory | undefined | null
): SensorCategoryMeta {
  return SENSOR_CATEGORIES[category ?? "other"] ?? SENSOR_CATEGORIES.other;
}
