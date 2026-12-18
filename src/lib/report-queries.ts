import {
  CITY_ORDER,
  CITIES,
  DEFAULT_CITY_ID,
  type CityId,
} from "@/lib/cities";
import { getDbPool } from "@/lib/db";
import {
  compareMatchedMonths,
  computeChainedIndex,
  lastCompleteMonth,
  median,
  trailingTwelveMonths,
  type MonthlyStatRow,
} from "@/lib/panel-index";
import {
  buildHistogram,
  computeDataConfidence,
  computeGini,
  computeParetoCurve,
  computeQuantiles,
  formatStreetLabel,
  pickArchetypeSensors,
  qualifyGini,
  translateDirectionLabel,
} from "@/lib/report-math";
import { classifySensorCategory } from "@/lib/sensor-category";
import type {
  HeatmapCell,
  MonthlySeasonalityPoint,
  NetworkYearPoint,
} from "@/types/analytics";
import type {
  CityReportResponse,
  ReportCityBenchmarkRow,
  ReportDailyPoint,
  ReportDepth,
  ReportDowPoint,
  ReportExecutiveBrief,
  ReportFinding,
  ReportHourlyPoint,
  ReportMoverRow,
  ReportPeriodStage,
  ReportQuantiles,
  ReportRecommendation,
  ReportSegmentRow,
  ReportSensorRow,
  ReportTimeBand,
} from "@/types/report";

const DAY_NAMES_FR = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
const MONTH_LABELS_FR = [
  "janv.",
  "févr.",
  "mars",
  "avr.",
  "mai",
  "juin",
  "juil.",
  "août",
  "sept.",
  "oct.",
  "nov.",
  "déc.",
];

const INDEX_BASE_YEAR = 2019;

const reportCache = new Map<
  CityId,
  { data: CityReportResponse; expiresAt: number }
>();

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function formatDecimalFr(val: number, digits = 1): string {
  return val.toFixed(digits).replace(".", ",");
}

function formatDateFrShort(iso: string | null): string {
  if (!iso) return "—";
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  const d = new Date(
    Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
  );
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatSignedPct(val: number): string {
  const rounded = Math.round(val);
  return `${rounded > 0 ? "+" : ""}${rounded} %`;
}

function formatFrNumber(val: number): string {
  return Math.round(val).toLocaleString("fr-FR");
}

function formatHourShort(h: number): string {
  return `${String(h).padStart(2, "0")}:00`;
}

function recentWindow(lastDate: string | null) {
  if (!lastDate) return null;
  const end = lastCompleteMonth(lastDate);
  const months = trailingTwelveMonths(end);
  const first = months[0];
  const label = `${MONTH_LABELS_FR[first.month - 1]} ${first.year} – ${MONTH_LABELS_FR[end.month - 1]} ${end.year}`;
  return { months, label };
}

function buildTimeBands(hourly: ReportHourlyPoint[]): ReportTimeBand[] {
  const defs = [
    { id: "night_deep", label: "Nuit profonde", hoursLabel: "02h–06h", hours: [2, 3, 4, 5, 6] },
    { id: "morning_rush", label: "Pointe matin", hoursLabel: "07h–09h", hours: [7, 8, 9] },
    { id: "late_morning", label: "Matinée", hoursLabel: "10h–11h", hours: [10, 11] },
    { id: "lunch", label: "Déjeuner", hoursLabel: "12h–14h", hours: [12, 13, 14] },
    { id: "afternoon", label: "Après-midi", hoursLabel: "15h–16h", hours: [15, 16] },
    { id: "evening_rush", label: "Pointe soir", hoursLabel: "17h–19h", hours: [17, 18, 19] },
    { id: "evening_night", label: "Soirée & nuit", hoursLabel: "20h–02h", hours: [20, 21, 22, 23, 0, 1] },
  ];

  const byHour = new Map(hourly.map((h) => [h.hour, h.avgAll]));
  const totalDaySum = hourly.reduce((acc, h) => acc + h.avgAll, 0);

  return defs.map((d) => {
    const bandSum = d.hours.reduce((acc, hr) => acc + (byHour.get(hr) ?? 0), 0);
    return {
      id: d.id,
      label: d.label,
      hoursLabel: d.hoursLabel,
      sharePct: totalDaySum > 0 ? round1((bandSum / totalDaySum) * 100) : 0,
      avgHourly: d.hours.length > 0 ? round1(bandSum / d.hours.length) : 0,
    };
  });
}

function classifyDepth(
  yearsCovered: number,
  distinctDays: number,
  validCalendarDays: number
): { depth: ReportDepth; label: string } {
  if (yearsCovered >= 2 || distinctDays >= 365) {
    return {
      depth: "longitudinal",
      label: `Série longitudinale (${yearsCovered} ans · ${formatFrNumber(distinctDays)} j)`,
    };
  }
  if (distinctDays >= 30) {
    return {
      depth: "seasonal",
      label: `Observation saisonnière (${distinctDays} jours)`,
    };
  }
  const incompleteDays = Math.max(0, distinctDays - validCalendarDays);
  return {
    depth: "snapshot",
    label: `Instantané court (${validCalendarDays} j complet${validCalendarDays > 1 ? "s" : ""}${
      incompleteDays > 0
        ? ` · ${incompleteDays} j incomplet${incompleteDays > 1 ? "s" : ""}`
        : ""
    })`,
  };
}

function generateFindings(params: {
  cityName: string;
  depth: ReportDepth;
  distinctDays: number;
  validCalendarDays: number;
  incompleteCalendarDays: number;
  installedSensors: number;
  activeSensors: number;
  silentSensorsCount: number;
  directionalSensors: number;
  gini: number;
  giniLabel: string;
  top20SharePct: number;
  top5SharePct: number;
  sensors: ReportSensorRow[];
  peakHour: number | null;
  peakHourAvg: number;
  troughHour: number | null;
  troughHourAvg: number;
  peakToTroughRatio: number | null;
  nightSharePct: number | null;
  hasBaseline2019: boolean;
  networkRecoveryPct: number | null;
  comparisonWindowLabel: string | null;
  latestChainedIndex: number | null;
  indexBaseYear: number | null;
  hasWeekendData: boolean;
  weekendDiffPct: number | null;
  validDayRatePct: number;
  partialValidDays: number;
}): ReportFinding[] {
  const findings: ReportFinding[] = [];
  const active = params.sensors.filter((s) => s.avgHourly > 0);
  const top1 = active[0];
  const top2 = active[1];

  // 1. Spatial concentration
  if (top1) {
    const top1Name = formatStreetLabel(top1.sensor_description);
    const top2Name = top2 ? formatStreetLabel(top2.sensor_description) : "";
    findings.push({
      id: "spatial_concentration",
      category: "Où vont les piétons ?",
      severity: params.gini >= 0.45 ? "insight" : "neutral",
      title: `20 % des capteurs captent ${formatDecimalFr(params.top20SharePct, 1)} % du flux (${params.giniLabel.toLowerCase()})`,
      detail: `Sur ${params.activeSensors} capteurs actifs (indice de Gini ${formatDecimalFr(params.gini, 2)}), les 5 artères majeures génèrent ${formatDecimalFr(params.top5SharePct, 1)} % des passages. Le pôle n°1 est « ${top1Name} » (${formatFrNumber(top1.avgHourly)} passages/h)${top2 ? `, suivi de « ${top2Name} » (${formatFrNumber(top2.avgHourly)}/h)` : ""}.`,
    });
  }

  // 2. Diurnal rhythm & nightlife
  if (params.peakHour !== null && params.troughHour !== null) {
    const ratioTxt =
      params.peakToTroughRatio !== null
        ? ` (~${Math.round(params.peakToTroughRatio)} fois plus de monde à ${formatHourShort(params.peakHour)} qu'à ${formatHourShort(params.troughHour)})`
        : "";
    findings.push({
      id: "diurnal_rhythm",
      category: "Rythme de la journée",
      severity: "insight",
      title: `Pic d'affluence à ${formatHourShort(params.peakHour)} (${formatFrNumber(params.peakHourAvg)} passages/h en moyenne par capteur)`,
      detail: `La fréquentation culmine à ${formatHourShort(params.peakHour)}${ratioTxt}. La tranche soirée et nuit (20h–02h) concentre ${params.nightSharePct !== null ? `${formatDecimalFr(params.nightSharePct, 1)} %` : "—"} des passages journaliers.`,
    });
  }

  // 3. Recovery / longitudinal vs snapshot scope
  if (
    params.hasBaseline2019 &&
    params.networkRecoveryPct !== null &&
    params.comparisonWindowLabel
  ) {
    const upCount = active.filter(
      (s) => s.recoveryPct !== null && s.recoveryPct >= 0
    ).length;
    const downCount = active.filter(
      (s) => s.recoveryPct !== null && s.recoveryPct < 0
    ).length;
    findings.push({
      id: "post2019_trajectory",
      category: "Tendance vs avant-COVID (2019)",
      severity: params.networkRecoveryPct >= 0 ? "positive" : "warning",
      title: `À rues comparables : ${formatSignedPct(params.networkRecoveryPct)} par rapport à 2019 (${params.comparisonWindowLabel})`,
      detail: `En ne comparant que les capteurs et mois présents à la fois en 2019 et aujourd'hui (${upCount} rues en hausse, ${downCount} en retrait), l'indice d'activité ressort à ${params.latestChainedIndex !== null ? formatDecimalFr(params.latestChainedIndex, 1) : "—"} pour 100 en 2019.`,
    });
  } else if (params.depth === "snapshot") {
    findings.push({
      id: "snapshot_scope",
      category: "Portée des données",
      severity: "warning",
      title: `Photo sur ${params.validCalendarDays} jour${params.validCalendarDays > 1 ? "s" : ""} complet${params.validCalendarDays > 1 ? "s" : ""} : pas de tendance annuelle`,
      detail: `Pour ${params.cityName}, la base locale contient ${params.distinctDays} jours récents${
        params.incompleteCalendarDays > 0
          ? ` (dont ${params.incompleteCalendarDays} journée${params.incompleteCalendarDays > 1 ? "s" : ""} incomplète${params.incompleteCalendarDays > 1 ? "s" : ""} exclue${params.incompleteCalendarDays > 1 ? "s" : ""} des moyennes)`
          : ""
      }${!params.hasWeekendData ? ", uniquement en semaine ouvrée (aucun samedi ni dimanche mesuré)" : ""}. Les chiffres décrivent fidèlement cette fenêtre sans extrapoler sur l'année.`,
    });
  }

  // 4. Usage / Weekend or Directional profile
  if (params.hasWeekendData && params.weekendDiffPct !== null) {
    const offices = active.filter((s) => s.category === "office").length;
    const leisures = active.filter((s) => s.category === "leisure").length;
    findings.push({
      id: "usage_segmentation",
      category: "Semaine vs Week-end",
      severity: "neutral",
      title: `Écart Week-end vs Semaine : ${formatSignedPct(params.weekendDiffPct)} (${offices} pôles bureaux · ${leisures} pôles loisirs)`,
      detail:
        params.weekendDiffPct < -5
          ? `La ville reste globalement portée par les trajets travail en semaine, même si ${leisures} secteurs attirent davantage le week-end.`
          : `Le réseau est équilibré entre activité de bureau en semaine (${offices} capteurs) et sorties/commerce le week-end (${leisures} capteurs).`,
    });
  } else if (params.directionalSensors > 0) {
    const withDir = active.filter(
      (s) => s.dir1Pct !== null && s.direction_1 && s.direction_2
    );
    const maxAsym = withDir.reduce<ReportSensorRow | null>(
      (best, cur) =>
        !best ||
        Math.abs((cur.dir1Pct ?? 50) - 50) > Math.abs((best.dir1Pct ?? 50) - 50)
          ? cur
          : best,
      null
    );
    if (maxAsym && maxAsym.dir1Pct !== null) {
      const domPct = Math.max(maxAsym.dir1Pct, 100 - maxAsym.dir1Pct);
      const dirLabel =
        translateDirectionLabel(maxAsym.dominantDirection) ??
        "le sens dominant";
      findings.push({
        id: "directional_asymmetry",
        category: "Sens de marche",
        severity: "neutral",
        title: `${withDir.length} axes à double sens mesurés (écart max ${Math.round(domPct)} % / ${Math.round(100 - domPct)} %)`,
        detail: `L'axe bidirectionnel le plus déséquilibré est « ${formatStreetLabel(maxAsym.sensor_description)} » (${Math.round(domPct)} % vers : ${dirLabel}).`,
      });
    }
  }

  // 5. Data Quality Audit
  const silentDetail =
    params.silentSensorsCount > 0
      ? ` ${params.silentSensorsCount} capteurs installés n'ont remonté aucune journée complète sur la fenêtre.`
      : " Tous les capteurs installés sont actifs.";
  const incompleteNote =
    params.incompleteCalendarDays > 0
      ? ` ${formatFrNumber(params.incompleteCalendarDays)} ${
          params.incompleteCalendarDays > 1
            ? "journées calendaires incomplètes (< 20 h publiées) ont été écartées"
            : "journée calendaire incomplète (< 20 h publiées) a été écartée"
        } des moyennes pour ne pas fausser le bilan.`
      : "";
  findings.push({
    id: "data_quality_audit",
    category: "Fiabilité des mesures",
    severity: params.silentSensorsCount > 10 ? "warning" : "neutral",
    title: `${formatDecimalFr(params.validDayRatePct, 1)} % de journées complètes retenues · ${params.activeSensors}/${params.installedSensors} capteurs actifs`,
    detail:
      (params.partialValidDays > 0
        ? `${formatFrNumber(params.partialValidDays)} journées de 20 à 23 h ont eu leurs heures creuses nocturnes remises à zéro (elles n'étaient pas publiées à 0 en Open Data).`
        : `Chaque journée retenue dispose d'au moins 20 heures publiées et d'un trafic non nul.`) +
      incompleteNote +
      silentDetail,
  });

  return findings;
}

function buildExecutiveBrief(params: {
  cityName: string;
  scope: {
    depth: ReportDepth;
    activeSensors: number;
    installedSensors: number;
    silentSensors: number;
    validCalendarDays: number;
    incompleteCalendarDays: number;
    yearsCovered: number;
    hasWeekendData: boolean;
    hasBaseline2019: boolean;
    firstDate: string | null;
    lastDate: string | null;
  };
  quantiles: ReportQuantiles;
  gini: number;
  giniLabel: string;
  top20SharePct: number;
  top5SharePct: number;
  peakHour: number | null;
  peakHourAvg: number;
  nightSharePct: number | null;
  networkRecoveryPct: number | null;
  top1: ReportSensorRow | undefined;
  timeBands: ReportTimeBand[];
  benchmarkRows: ReportCityBenchmarkRow[];
}): ReportExecutiveBrief {
  const { scope, quantiles, top1 } = params;
  const medianVsMeanRatio =
    quantiles.median > 0 ? quantiles.mean / quantiles.median : 1;

  const sortedBands = [...params.timeBands].sort((a, b) => b.sharePct - a.sharePct);
  const b1 = sortedBands[0];
  const b2 = sortedBands[1];

  const dateRangeFr = `${formatDateFrShort(scope.firstDate)} → ${formatDateFrShort(scope.lastDate)}`;
  const top1Name = top1 ? formatStreetLabel(top1.sensor_description) : "les pôles centraux";

  const headline =
    scope.depth === "longitudinal"
      ? `${params.cityName} : un grand réseau suivi sur ${scope.yearsCovered} ans, encore ${
          params.networkRecoveryPct !== null && params.networkRecoveryPct < 0
            ? `${Math.abs(Math.round(params.networkRecoveryPct))} % sous son niveau de 2019`
            : "dynamique"
        }, porté par ses axes commerçants et culturels.`
      : `${params.cityName} : une photographie sur ${scope.validCalendarDays} jour${scope.validCalendarDays > 1 ? "s" : ""} complet${scope.validCalendarDays > 1 ? "s" : ""} montrant un trafic ${
          params.gini >= 0.5 ? "très concentré sur quelques artères centrales" : "structuré autour de grands axes piétons"
        }.`;

  const p1 = `Sur les ${scope.installedSensors} capteurs installés à ${params.cityName}, ${scope.activeSensors} disposent de journées complètes exploitables. Une rue typique (médiane) voit passer ${formatFrNumber(quantiles.median)} piétons/h, alors que la moyenne grimpe à ${formatFrNumber(quantiles.mean)}/h — un écart de ×${formatDecimalFr(medianVsMeanRatio, 1)} causé par les très grandes artères comme ${top1 ? `« ${top1Name} » (${formatFrNumber(top1.avgHourly)}/h)` : top1Name}.`;

  const p2 = `${formatDecimalFr(params.top20SharePct, 1)} % de tous les passages comptés se concentrent sur seulement 20 % des capteurs (${params.giniLabel.toLowerCase()}, Gini ${formatDecimalFr(params.gini, 2)}). Le pic d'activité survient à ${params.peakHour !== null ? formatHourShort(params.peakHour) : "l'après-midi"} (${formatFrNumber(params.peakHourAvg)}/h par capteur)${b1 && b2 ? `, et les deux créneaux ${b1.label.toLowerCase()} (${b1.hoursLabel}) + ${b2.label.toLowerCase()} (${b2.hoursLabel}) totalisent ${round1(b1.sharePct + b2.sharePct).toFixed(0)} % du trafic quotidien` : ""}.`;

  const p3 =
    scope.depth === "longitudinal"
      ? `Grâce à ${scope.yearsCovered} ans d'historique continu (${dateRangeFr}), les tendances avant/après 2019 sont mesurées à capteurs et mois identiques. ${
          params.networkRecoveryPct !== null
            ? `La fréquentation globale reste à ${formatSignedPct(params.networkRecoveryPct)} par rapport à 2019, avec de forts écarts entre les quartiers de bureaux et les rues de loisirs.`
            : ""
        }`
      : `Prudence de lecture : ces chiffres couvrent une fenêtre courte (${dateRangeFr})${
          scope.incompleteCalendarDays > 0
            ? `, dont ${scope.incompleteCalendarDays} journée${scope.incompleteCalendarDays > 1 ? "s" : ""} incomplète${scope.incompleteCalendarDays > 1 ? "s" : ""} écartée${scope.incompleteCalendarDays > 1 ? "s" : ""}`
            : ""
        }${
          !scope.hasWeekendData
            ? " et uniquement des jours de semaine ouvrés (sans samedi ni dimanche)"
            : ""
        }. Ils montrent fidèlement la hiérarchie des rues mesurées, sans prétendre résumer toute l'année.`;

  const spatial = `Les 5 rues les plus fréquentées pèsent à elles seules ${formatDecimalFr(params.top5SharePct, 1)} % du total mesuré (${params.giniLabel.toLowerCase()}).`;
  const temporal =
    b1 && b2
      ? `L'activité atteint son sommet à ${params.peakHour !== null ? formatHourShort(params.peakHour) : "—"} ; les créneaux ${b1.label.toLowerCase()} et ${b2.label.toLowerCase()} concentrent ${round1(b1.sharePct + b2.sharePct).toFixed(0)} % de la journée.`
      : `Le pic quotidien est atteint à ${params.peakHour !== null ? formatHourShort(params.peakHour) : "—"}.`;
  const distribution = `Une rue médiane compte ${formatFrNumber(quantiles.median)}/h, mais les 10 % d'artères les plus animées dépassent ${formatFrNumber(quantiles.p90)}/h (jusqu'à ${formatFrNumber(quantiles.max)}/h).`;
  const curBench = params.benchmarkRows.find((r) => r.name === params.cityName);
  const benchmark = curBench
    ? `Attention : chaque réseau place ses capteurs différemment (${params.cityName} : ${curBench.activeSensors}/${curBench.installedSensors} actifs, ${curBench.comparabilityNote.toLowerCase()}).`
    : "Comparez les ordres de grandeur en gardant à l'esprit les écarts de période et de maillage entre villes.";

  return {
    headline,
    paragraphs: [p1, p2, p3],
    takeaways: {
      spatial,
      temporal,
      distribution,
      benchmark,
    },
  };
}

function buildRecommendations(params: {
  cityName: string;
  scope: {
    activeSensors: number;
    installedSensors: number;
    silentSensors: number;
    hasWeekendData: boolean;
    hasBaseline2019: boolean;
    incompleteCalendarDays: number;
  };
  top5SharePct: number;
  peakHour: number | null;
  timeBands: ReportTimeBand[];
  topGainers: ReportMoverRow[];
  topDecliners: ReportMoverRow[];
  top1: ReportSensorRow | undefined;
}): ReportRecommendation[] {
  const recs: ReportRecommendation[] = [];
  const sortedBands = [...params.timeBands].sort((a, b) => b.sharePct - a.sharePct);
  const b1 = sortedBands[0];
  const b2 = sortedBands[1];

  // 1. Maintenance / coverage
  if (params.scope.silentSensors > 0) {
    const pctSilent = Math.round(
      (params.scope.silentSensors / Math.max(1, params.scope.installedSensors)) *
        100
    );
    recs.push({
      id: "sensor_maintenance",
      theme: "Qualité du réseau",
      priority: pctSilent >= 30 ? "high" : "medium",
      title: `Auditer les ${params.scope.silentSensors} capteurs silencieux (${pctSilent} % du parc)`,
      detail: `${params.scope.silentSensors} capteurs sur ${params.scope.installedSensors} n'ont remonté aucune journée complète sur la période (hors ligne, récemment posés ou en maintenance). Les remettre en service ou clarifier leur statut évitera de sous-estimer certains quartiers.`,
    });
  } else {
    recs.push({
      id: "sensor_full_health",
      theme: "Qualité du réseau",
      priority: "info",
      title: `Parc 100 % opérationnel sur la fenêtre mesurée (${params.scope.activeSensors}/${params.scope.installedSensors} actifs)`,
      detail: `Tous les capteurs installés ont produit des journées complètes exploitables${
        params.scope.incompleteCalendarDays > 0
          ? `, hormis ${params.scope.incompleteCalendarDays} journée${params.scope.incompleteCalendarDays > 1 ? "s" : ""} en cours/incomplète${params.scope.incompleteCalendarDays > 1 ? "s" : ""} automatiquement filtrée${params.scope.incompleteCalendarDays > 1 ? "s" : ""}.`
          : "."
      }`,
    });
  }

  // 2. Priority arteries
  recs.push({
    id: "top5_prioritization",
    theme: "Gestion terrain",
    priority: params.top5SharePct >= 35 ? "high" : "medium",
    title: `Prioriser les aménagements sur les 5 artères majeures (${formatDecimalFr(params.top5SharePct, 1)} % du flux)`,
    detail: `Propreté, sécurisation des traversées, mobilier urbain ou animations commerciales ont un effet de levier maximal sur ce Top 5${params.top1 ? `, mené par « ${formatStreetLabel(params.top1.sensor_description)} »` : ""}.`,
  });

  // 3. Key time windows
  if (b1 && b2) {
    recs.push({
      id: "time_window_ops",
      theme: "Créneaux clés",
      priority: "info",
      title: `Cibler ${b1.hoursLabel} et ${b2.hoursLabel} (${round1(b1.sharePct + b2.sharePct).toFixed(0)} % des passages)`,
      detail: `Les plages « ${b1.label} » (${formatDecimalFr(b1.sharePct, 1)} %) et « ${b2.label} » (${formatDecimalFr(b2.sharePct, 1)} %) concentrent l'essentiel de l'activité${params.peakHour !== null ? `, avec un sommet à ${formatHourShort(params.peakHour)}` : ""}. Les créneaux de nuit/aube restent idéaux pour la logistique lourde et la maintenance.`,
    });
  }

  // 4. Longitudinal contrast or Snapshot completion
  if (
    params.scope.hasBaseline2019 &&
    (params.topGainers.length > 0 || params.topDecliners.length > 0)
  ) {
    const g = params.topGainers[0];
    const d = params.topDecliners[0];
    recs.push({
      id: "divergence_2019",
      theme: "Dynamique urbaine",
      priority: "medium",
      title: "Accompagner les secteurs en repli face aux pôles résidentiels/loisirs en hausse",
      detail: `${g ? `Plus forte progression vs 2019 : « ${formatStreetLabel(g.sensor_description)} » (${formatSignedPct(g.recoveryPct)}). ` : ""}${d ? `Plus fort repli : « ${formatStreetLabel(d.sensor_description)} » (${formatSignedPct(d.recoveryPct)}).` : ""} L'analyse par quartier permet d'adapter l'offre commerciale et les animations hors horaires de bureau.`,
    });
  } else if (!params.scope.hasWeekendData) {
    recs.push({
      id: "extend_etl_history",
      theme: "Enrichissement des données",
      priority: "high",
      title: "Étendre la collecte sur au moins 7 jours (dont samedi & dimanche)",
      detail: `Sans données de week-end pour ${params.cityName}, il est encore impossible de distinguer automatiquement les rues de bureaux des rues commerçantes/loisirs, ni d'observer l'effet saisonnier.`,
    });
  }

  return recs;
}

export async function getCityReportData(
  city: CityId = DEFAULT_CITY_ID
): Promise<CityReportResponse> {
  const now = Date.now();
  const cached = reportCache.get(city);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const pool = getDbPool();
  const cityCfg = CITIES[city] ?? CITIES[DEFAULT_CITY_ID];

  const [
    sensorsRes,
    dailyQualityRes,
    hourlyRes,
    cityHeatmapRes,
    sensorHourlyRes,
    dowRes,
    recentDailyRes,
    yearlyRes,
    peakSensorRes,
    monthlyRes,
    monthlySeasonRes,
    etlRes,
    allSensorsBenchmarkRes,
    allCitiesNightPeakRes,
  ] = await Promise.all([
    // 1. All sensors in current city + summary + max peak
    pool.query<{
      location_id: number;
      sensor_name: string | null;
      sensor_description: string | null;
      status: string | null;
      direction_1: string | null;
      direction_2: string | null;
      latitude: number | null;
      longitude: number | null;
      first_date: string | null;
      last_date: string | null;
      valid_days: number;
      total_all_time: string;
      avg_all_time: number | null;
      avg_2019: number | null;
      avg_recent: number | null;
      avg_weekday: number | null;
      avg_weekend: number | null;
      record_day_date: string | null;
      record_day_total: string | null;
      peak_hourly: number | null;
    }>(
      `
      WITH sensor_peaks AS (
        SELECT location_id, MAX(peak_hourly)::INTEGER AS peak_hourly
        FROM mv_sensor_yearly_stats
        GROUP BY location_id
      )
      SELECT
        s.location_id,
        s.sensor_name,
        s.sensor_description,
        s.status,
        s.direction_1,
        s.direction_2,
        s.latitude,
        s.longitude,
        m.first_date::TEXT AS first_date,
        m.last_date::TEXT AS last_date,
        COALESCE(m.valid_days, 0)::INTEGER AS valid_days,
        COALESCE(m.total_all_time, 0)::BIGINT::TEXT AS total_all_time,
        m.avg_all_time,
        m.avg_2019,
        m.avg_recent,
        m.avg_weekday,
        m.avg_weekend,
        m.record_day_date::TEXT AS record_day_date,
        m.record_day_total::BIGINT::TEXT AS record_day_total,
        sp.peak_hourly
      FROM sensors s
      LEFT JOIN mv_sensor_summary m ON m.location_id = s.location_id
      LEFT JOIN sensor_peaks sp ON sp.location_id = s.location_id
      WHERE s.city = $1
      ORDER BY COALESCE(m.avg_recent, m.avg_all_time, 0) DESC, s.location_id ASC
      `,
      [city]
    ),

    // 2. Daily quality summary across all cities (via mv_sensor_daily)
    pool.query<{
      city: string;
      raw_rows: string;
      valid_days: number;
      invalid_days: number;
      partial_valid_days: number;
      distinct_days: number;
      valid_calendar_days: number;
      min_date: string | null;
      max_date: string | null;
    }>(`
      SELECT
        s.city,
        COALESCE(SUM(d.hours_reported), 0)::BIGINT::TEXT AS raw_rows,
        COUNT(*) FILTER (WHERE d.is_valid)::INTEGER AS valid_days,
        COUNT(*) FILTER (WHERE NOT d.is_valid)::INTEGER AS invalid_days,
        COUNT(*) FILTER (WHERE d.is_valid AND d.hours_reported BETWEEN 20 AND 23)::INTEGER AS partial_valid_days,
        COUNT(DISTINCT d.sensing_date)::INTEGER AS distinct_days,
        COUNT(DISTINCT d.sensing_date) FILTER (WHERE d.is_valid)::INTEGER AS valid_calendar_days,
        TO_CHAR(MIN(d.sensing_date), 'YYYY-MM-DD') AS min_date,
        TO_CHAR(MAX(d.sensing_date), 'YYYY-MM-DD') AS max_date
      FROM mv_sensor_daily d
      JOIN sensors s ON s.location_id = d.location_id
      GROUP BY s.city
    `),

    // 3. Hourly 24h profile with inter-sensor P25/P50/P75 + weekday/weekend
    pool.query<{
      hour: number;
      avg_all: number;
      weekday_avg: number | null;
      weekend_avg: number | null;
      p25: number;
      p50: number;
      p75: number;
    }>(
      `
      WITH per_sensor_hour AS (
        SELECT
          d.location_id,
          d.hourday::INTEGER AS hour,
          SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)
            / NULLIF(SUM(d.sample_count), 0) AS avg_all,
          SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)
            FILTER (WHERE d.isodow <= 5)
            / NULLIF(SUM(d.sample_count) FILTER (WHERE d.isodow <= 5), 0) AS avg_wd,
          SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)
            FILTER (WHERE d.isodow >= 6)
            / NULLIF(SUM(d.sample_count) FILTER (WHERE d.isodow >= 6), 0) AS avg_we
        FROM mv_sensor_dow_hour_stats d
        JOIN sensors s ON s.location_id = d.location_id
        WHERE s.city = $1
        GROUP BY d.location_id, d.hourday
      )
      SELECT
        hour,
        ROUND(AVG(avg_all)::NUMERIC, 1)::DOUBLE PRECISION AS avg_all,
        ROUND(AVG(avg_wd)::NUMERIC, 1)::DOUBLE PRECISION AS weekday_avg,
        ROUND(AVG(avg_we)::NUMERIC, 1)::DOUBLE PRECISION AS weekend_avg,
        ROUND(PERCENTILE_CONT(0.25) WITHIN GROUP (ORDER BY avg_all)::NUMERIC, 1)::DOUBLE PRECISION AS p25,
        ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY avg_all)::NUMERIC, 1)::DOUBLE PRECISION AS p50,
        ROUND(PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY avg_all)::NUMERIC, 1)::DOUBLE PRECISION AS p75
      FROM per_sensor_hour
      GROUP BY hour
      ORDER BY hour ASC
      `,
      [city]
    ),

    // 4. Citywide 7x24 heatmap
    pool.query<{
      isodow: number;
      hourday: number;
      avg_count: number;
    }>(
      `
      SELECT
        d.isodow::INTEGER AS isodow,
        d.hourday::INTEGER AS hourday,
        ROUND(AVG(COALESCE(d.avg_count_recent, d.avg_count_all))::NUMERIC, 1)::DOUBLE PRECISION AS avg_count
      FROM mv_sensor_dow_hour_stats d
      JOIN sensors s ON s.location_id = d.location_id
      WHERE s.city = $1
      GROUP BY d.isodow, d.hourday
      ORDER BY d.isodow ASC, d.hourday ASC
      `,
      [city]
    ),

    // 5. Per-sensor night share, peak hour, hourly 24h profile & directional splits
    pool.query<{
      location_id: number;
      night_share_pct: number | null;
      avg_dir1: number | null;
      avg_dir2: number | null;
      peak_hour: number | null;
      hourly_map: Record<string, number> | null;
    }>(
      `
      WITH sensor_dir AS (
        SELECT
          d.location_id,
          (
            SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)
              FILTER (WHERE d.hourday IN (20, 21, 22, 23, 0, 1))
            / NULLIF(SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count), 0) * 100.0
          )::DOUBLE PRECISION AS night_share_pct,
          (
            SUM(d.avg_dir1 * d.sample_count) FILTER (WHERE d.avg_dir1 IS NOT NULL)
            / NULLIF(SUM(d.sample_count) FILTER (WHERE d.avg_dir1 IS NOT NULL), 0)
          )::DOUBLE PRECISION AS avg_dir1,
          (
            SUM(d.avg_dir2 * d.sample_count) FILTER (WHERE d.avg_dir2 IS NOT NULL)
            / NULLIF(SUM(d.sample_count) FILTER (WHERE d.avg_dir2 IS NOT NULL), 0)
          )::DOUBLE PRECISION AS avg_dir2
        FROM mv_sensor_dow_hour_stats d
        JOIN sensors s ON s.location_id = d.location_id
        WHERE s.city = $1
        GROUP BY d.location_id
      ),
      sensor_hour AS (
        SELECT
          d.location_id,
          d.hourday::INTEGER AS hourday,
          SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)
            / NULLIF(SUM(d.sample_count), 0) AS h_avg
        FROM mv_sensor_dow_hour_stats d
        JOIN sensors s ON s.location_id = d.location_id
        WHERE s.city = $1
        GROUP BY d.location_id, d.hourday
      ),
      sensor_peak AS (
        SELECT DISTINCT ON (location_id)
          location_id,
          hourday AS peak_hour
        FROM sensor_hour
        ORDER BY location_id, h_avg DESC NULLS LAST, hourday ASC
      ),
      sensor_profile AS (
        SELECT
          location_id,
          JSON_OBJECT_AGG(hourday, ROUND(COALESCE(h_avg, 0)::NUMERIC, 1)) AS hourly_map
        FROM sensor_hour
        GROUP BY location_id
      )
      SELECT
        sd.location_id,
        sd.night_share_pct,
        sd.avg_dir1,
        sd.avg_dir2,
        sp.peak_hour,
        sp2.hourly_map
      FROM sensor_dir sd
      LEFT JOIN sensor_peak sp ON sp.location_id = sd.location_id
      LEFT JOIN sensor_profile sp2 ON sp2.location_id = sd.location_id
      `,
      [city]
    ),

    // 6. Day of week profile (1..7)
    pool.query<{
      isodow: number;
      sensor_days: number;
      avg_daily: number;
    }>(
      `
      SELECT
        EXTRACT(ISODOW FROM d.sensing_date)::INTEGER AS isodow,
        COUNT(*)::INTEGER AS sensor_days,
        ROUND(AVG(d.day_total)::NUMERIC, 0)::DOUBLE PRECISION AS avg_daily
      FROM mv_sensor_daily d
      JOIN sensors s ON s.location_id = d.location_id
      WHERE s.city = $1 AND d.is_valid
      GROUP BY 1
      ORDER BY 1 ASC
      `,
      [city]
    ),

    // 7. Recent calendar days (up to 14)
    pool.query<{
      date: string;
      isodow: number;
      total_volume: string;
      valid_sensors: number;
      total_sensors_seen: number;
      avg_hourly: number;
    }>(
      `
      SELECT
        TO_CHAR(d.sensing_date, 'YYYY-MM-DD') AS date,
        EXTRACT(ISODOW FROM d.sensing_date)::INTEGER AS isodow,
        COALESCE(SUM(d.day_total) FILTER (WHERE d.is_valid), 0)::BIGINT::TEXT AS total_volume,
        COUNT(*) FILTER (WHERE d.is_valid)::INTEGER AS valid_sensors,
        COUNT(*)::INTEGER AS total_sensors_seen,
        ROUND(COALESCE(AVG(d.day_total) FILTER (WHERE d.is_valid) / 24.0, 0)::NUMERIC, 1)::DOUBLE PRECISION AS avg_hourly
      FROM mv_sensor_daily d
      JOIN sensors s ON s.location_id = d.location_id
      WHERE s.city = $1
      GROUP BY d.sensing_date
      ORDER BY d.sensing_date DESC
      LIMIT 14
      `,
      [city]
    ),

    // 8. Yearly network history
    pool.query<{
      year: number;
      active_sensors: number;
      avg_per_sensor: number;
      weekday_avg: number | null;
      weekend_avg: number | null;
      total_count: string;
      avg_coverage: number;
      max_peak_hourly: number;
    }>(
      `
      SELECT
        y.year::INTEGER AS year,
        COUNT(*)::INTEGER AS active_sensors,
        ROUND(AVG(y.avg_hourly)::NUMERIC, 1)::DOUBLE PRECISION AS avg_per_sensor,
        ROUND(AVG(y.weekday_avg)::NUMERIC, 1)::DOUBLE PRECISION AS weekday_avg,
        ROUND(AVG(y.weekend_avg)::NUMERIC, 1)::DOUBLE PRECISION AS weekend_avg,
        SUM(y.total_count)::BIGINT::TEXT AS total_count,
        AVG(y.coverage)::DOUBLE PRECISION AS avg_coverage,
        MAX(y.peak_hourly)::INTEGER AS max_peak_hourly
      FROM mv_sensor_yearly_stats y
      JOIN sensors s ON s.location_id = y.location_id
      WHERE s.city = $1
      GROUP BY y.year
      ORDER BY y.year ASC
      `,
      [city]
    ),

    // 9. All-time peak hourly event for current city
    pool.query<{
      year: number;
      peak_hourly: number;
      sensor_description: string | null;
    }>(
      `
      SELECT
        y.year::INTEGER AS year,
        y.peak_hourly::INTEGER AS peak_hourly,
        COALESCE(s.sensor_description, s.sensor_name) AS sensor_description
      FROM mv_sensor_yearly_stats y
      JOIN sensors s ON s.location_id = y.location_id
      WHERE s.city = $1
      ORDER BY y.peak_hourly DESC, y.year DESC
      LIMIT 1
      `,
      [city]
    ),

    // 10. Monthly stats for chained index & matched-months 2019 comparison
    pool.query<MonthlyStatRow>(
      `
      SELECT
        m.location_id,
        m.year::INTEGER AS year,
        m.month::INTEGER AS month,
        m.avg_hourly,
        m.coverage
      FROM mv_sensor_monthly_stats m
      JOIN sensors s ON s.location_id = m.location_id
      WHERE s.city = $1
      `,
      [city]
    ),

    // 11. Citywide monthly seasonality (1..12)
    pool.query<{
      month: number;
      avg_hourly: number;
      valid_years: number;
    }>(
      `
      SELECT
        m.month::INTEGER AS month,
        ROUND(AVG(m.avg_hourly)::NUMERIC, 1)::DOUBLE PRECISION AS avg_hourly,
        COUNT(DISTINCT m.year)::INTEGER AS valid_years
      FROM mv_sensor_monthly_stats m
      JOIN sensors s ON s.location_id = m.location_id
      WHERE s.city = $1 AND m.coverage >= 0.5
      GROUP BY m.month
      ORDER BY m.month ASC
      `,
      [city]
    ),

    // 12. Latest ETL run per city
    pool
      .query<{
        city: string;
        status: string;
        finished_at: string | null;
        rows_upserted: number | null;
        warnings: string | null;
      }>(
        `
        SELECT DISTINCT ON (city)
          city,
          status,
          TO_CHAR(COALESCE(finished_at, started_at) AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI') AS finished_at,
          rows_upserted,
          warnings
        FROM etl_runs
        ORDER BY city, run_id DESC
        `
      )
      .catch(() => ({
        rows: [] as Array<{
          city: string;
          status: string;
          finished_at: string | null;
          rows_upserted: number | null;
          warnings: string | null;
        }>,
      })),

    // 13. All sensors summary for cross-city benchmark
    pool.query<{
      city: string;
      location_id: number;
      avg_recent: number | null;
      avg_all_time: number | null;
      valid_days: number;
      peak_hourly: number | null;
    }>(`
      WITH sp AS (
        SELECT location_id, MAX(peak_hourly)::INTEGER AS peak_hourly
        FROM mv_sensor_yearly_stats
        GROUP BY location_id
      )
      SELECT
        s.city,
        s.location_id,
        m.avg_recent,
        m.avg_all_time,
        COALESCE(m.valid_days, 0)::INTEGER AS valid_days,
        sp.peak_hourly
      FROM sensors s
      LEFT JOIN mv_sensor_summary m ON m.location_id = s.location_id
      LEFT JOIN sp ON sp.location_id = s.location_id
    `),

    // 14. Cross-city nocturnal share & peak hour
    pool.query<{
      city: string;
      night_share_pct: number | null;
      peak_hour: number | null;
    }>(`
      WITH city_hour AS (
        SELECT
          s.city,
          d.hourday::INTEGER AS hourday,
          AVG(COALESCE(d.avg_count_recent, d.avg_count_all)) AS h_avg
        FROM mv_sensor_dow_hour_stats d
        JOIN sensors s ON s.location_id = d.location_id
        GROUP BY s.city, d.hourday
      ),
      city_night AS (
        SELECT
          city,
          (
            SUM(h_avg) FILTER (WHERE hourday IN (20, 21, 22, 23, 0, 1))
            / NULLIF(SUM(h_avg), 0) * 100.0
          )::DOUBLE PRECISION AS night_share_pct
        FROM city_hour
        GROUP BY city
      ),
      city_peak AS (
        SELECT DISTINCT ON (city)
          city,
          hourday AS peak_hour
        FROM city_hour
        ORDER BY city, h_avg DESC NULLS LAST, hourday ASC
      )
      SELECT
        cn.city,
        cn.night_share_pct,
        cp.peak_hour
      FROM city_night cn
      LEFT JOIN city_peak cp ON cp.city = cn.city
    `),
  ]);

  // Quality & dates for current city
  const qualityMap = new Map(dailyQualityRes.rows.map((r) => [r.city, r]));
  const curQuality = qualityMap.get(city);
  const rawRows = Number(curQuality?.raw_rows ?? 0);
  const validSensorDays = Number(curQuality?.valid_days ?? 0);
  const invalidSensorDays = Number(curQuality?.invalid_days ?? 0);
  const totalSensorDays = validSensorDays + invalidSensorDays;
  const validDayRatePct =
    totalSensorDays > 0 ? round1((validSensorDays / totalSensorDays) * 100) : 0;
  const partialValidDays20to23h = Number(curQuality?.partial_valid_days ?? 0);
  const partialValidRatePct =
    validSensorDays > 0
      ? round1((partialValidDays20to23h / validSensorDays) * 100)
      : 0;
  const distinctCalendarDays = Number(curQuality?.distinct_days ?? 0);
  const validCalendarDays = Number(curQuality?.valid_calendar_days ?? 0);
  const incompleteCalendarDays = Math.max(
    0,
    distinctCalendarDays - validCalendarDays
  );
  const hemisphere: "north" | "south" =
    cityCfg.view.center[1] < 0 ? "south" : "north";
  const firstDate = curQuality?.min_date ?? null;
  const lastDate = curQuality?.max_date ?? null;

  // Chained index & matched-months 2019 comparison
  const monthlyRows: MonthlyStatRow[] = monthlyRes.rows.map((r) => ({
    location_id: Number(r.location_id),
    year: Number(r.year),
    month: Number(r.month),
    avg_hourly: Number(r.avg_hourly),
    coverage: Number(r.coverage),
  }));
  const chained = computeChainedIndex(monthlyRows, INDEX_BASE_YEAR);
  const indexBaseYear = chained.has(INDEX_BASE_YEAR)
    ? INDEX_BASE_YEAR
    : null;
  const window = indexBaseYear ? recentWindow(lastDate) : null;
  const matched2019 = window
    ? compareMatchedMonths(monthlyRows, window.months, INDEX_BASE_YEAR)
    : new Map<
        number,
        ReturnType<typeof compareMatchedMonths> extends Map<number, infer V>
          ? V
          : never
      >();

  // Per-sensor hourly extras map
  const sensorExtrasMap = new Map(
    sensorHourlyRes.rows.map((r) => [r.location_id, r])
  );

  // Build sensor rows
  const baseSensors = sensorsRes.rows.map((r) => {
    const validDays = Number(r.valid_days ?? 0);
    const avgAll = Number(r.avg_all_time ?? 0);
    const avgRecent = r.avg_recent !== null ? Number(r.avg_recent) : null;
    const effectiveAvg =
      validDays > 0 ? Number(avgRecent ?? avgAll) : 0;
    const avgWd = r.avg_weekday !== null ? Number(r.avg_weekday) : null;
    const avgWe = r.avg_weekend !== null ? Number(r.avg_weekend) : null;
    const weekendDiffPct =
      avgWd !== null && avgWd > 0 && avgWe !== null
        ? round1(((avgWe - avgWd) / avgWd) * 100)
        : null;
    const cmp = matched2019.get(r.location_id);
    const recoveryPct = cmp ? round1((cmp.ratio - 1) * 100) : null;
    const extras = sensorExtrasMap.get(r.location_id);
    const d1 = extras?.avg_dir1 !== null && extras?.avg_dir1 !== undefined ? round1(extras.avg_dir1) : null;
    const d2 = extras?.avg_dir2 !== null && extras?.avg_dir2 !== undefined ? round1(extras.avg_dir2) : null;
    const dirSum = (d1 ?? 0) + (d2 ?? 0);
    const hasTwoDirs = Boolean(r.direction_1 && r.direction_2);
    const dir1Pct =
      hasTwoDirs && d1 !== null && d2 !== null && dirSum > 0
        ? round1((d1 / dirSum) * 100)
        : null;
    const dominantDirection =
      dir1Pct !== null
        ? dir1Pct >= 50
          ? r.direction_1
          : r.direction_2
        : null;

    const rawDesc = r.sensor_description ?? r.sensor_name ?? `Capteur ${r.location_id}`;
    const displayName = formatStreetLabel(rawDesc);

    return {
      location_id: r.location_id,
      sensor_name: r.sensor_name ?? `Capteur ${r.location_id}`,
      sensor_description: rawDesc,
      displayName,
      status: r.status ?? "A",
      lat: Number(r.latitude ?? cityCfg.view.center[1]),
      lon: Number(r.longitude ?? cityCfg.view.center[0]),
      category: classifySensorCategory(avgWd, avgWe),
      direction_1: r.direction_1,
      direction_2: r.direction_2,
      avgHourly: round1(effectiveAvg),
      avgRecent: avgRecent !== null ? round1(avgRecent) : null,
      avgWeekday: avgWd !== null ? round1(avgWd) : null,
      avgWeekend: avgWe !== null ? round1(avgWe) : null,
      weekendDiffPct,
      recoveryPct,
      recoveryMatchedMonths: cmp?.matchedMonths ?? null,
      validDays,
      totalAllTime: Number(r.total_all_time ?? 0),
      recordDayDate: r.record_day_date,
      recordDayTotal:
        r.record_day_total !== null ? Number(r.record_day_total) : null,
      peakHourly: r.peak_hourly !== null ? Number(r.peak_hourly) : null,
      nightSharePct:
        extras?.night_share_pct != null
          ? round1(extras.night_share_pct)
          : null,
      dir1Avg: d1,
      dir2Avg: d2,
      dir1Pct,
      dominantDirection,
      peakHour: extras?.peak_hour ?? null,
      hourlyMap: extras?.hourly_map ?? null,
      cmp,
    };
  });

  baseSensors.sort((a, b) => b.avgHourly - a.avgHourly || a.location_id - b.location_id);

  const descCounts = new Map<string, number>();
  for (const s of baseSensors) {
    descCounts.set(s.displayName, (descCounts.get(s.displayName) ?? 0) + 1);
  }

  const activeRows = baseSensors.filter((s) => s.avgHourly > 0 && s.validDays > 0);
  const silentRows = baseSensors.filter((s) => s.avgHourly <= 0 || s.validDays === 0);
  const totalActiveHourlySum = activeRows.reduce((acc, s) => acc + s.avgHourly, 0);
  const top20CutoffCount = Math.max(1, Math.ceil(activeRows.length * 0.2));

  // Distribution, Gini, Pareto (computed before building sensors so vsMedianRatio is ready)
  const activeVolumes = activeRows.map((s) => s.avgHourly);
  const quantiles = computeQuantiles(activeVolumes);
  const gini = computeGini(activeVolumes);
  const pareto = computeParetoCurve(activeVolumes);
  const histogram = buildHistogram(activeVolumes, 8);

  let activeRank = 0;
  let cumShare = 0;
  const sensors: ReportSensorRow[] = baseSensors.map((s) => {
    const isActive = s.avgHourly > 0 && s.validDays > 0;
    const isDup = (descCounts.get(s.displayName) ?? 0) > 1;
    const d1Label = translateDirectionLabel(s.direction_1);
    const d2Label = translateDirectionLabel(s.direction_2);
    const disambiguator = isDup
      ? d1Label && d2Label
        ? `${d1Label} ↔ ${d2Label}`
        : s.sensor_name
      : null;

    if (isActive) {
      activeRank += 1;
      const share =
        totalActiveHourlySum > 0
          ? (s.avgHourly / totalActiveHourlySum) * 100
          : 0;
      cumShare += share;
      const tier: ReportSensorRow["tier"] =
        activeRank <= top20CutoffCount
          ? "top20"
          : cumShare <= 80
            ? "mid"
            : "low";
      const hourlyProfile24 = Array.from({ length: 24 }, (_, h) =>
        Number(s.hourlyMap?.[String(h)] ?? 0)
      );
      const rawRatio =
        quantiles.median > 0 ? s.avgHourly / quantiles.median : null;
      const vsMedianRatio =
        rawRatio !== null
          ? rawRatio < 0.1
            ? Math.max(0.01, Math.round(rawRatio * 100) / 100)
            : round1(rawRatio)
          : null;

      return {
        location_id: s.location_id,
        sensor_name: s.sensor_name,
        sensor_description: s.sensor_description,
        displayName: s.displayName,
        disambiguator,
        status: s.status,
        lat: s.lat,
        lon: s.lon,
        category: s.category,
        direction_1: s.direction_1,
        direction_2: s.direction_2,
        rank: activeRank,
        avgHourly: s.avgHourly,
        avgRecent: s.avgRecent,
        avgWeekday: s.avgWeekday,
        avgWeekend: s.avgWeekend,
        weekendDiffPct: s.weekendDiffPct,
        recoveryPct: s.recoveryPct,
        recoveryMatchedMonths: s.recoveryMatchedMonths,
        shareOfNetworkPct: round1(share),
        cumulativeSharePct: Math.min(100, round1(cumShare)),
        tier,
        validDays: s.validDays,
        recordDayDate: s.recordDayDate,
        recordDayTotal: s.recordDayTotal,
        peakHourly: s.peakHourly,
        nightSharePct: s.nightSharePct,
        dir1Avg: s.dir1Avg,
        dir2Avg: s.dir2Avg,
        dir1Pct: s.dir1Pct,
        dominantDirection: s.dominantDirection,
        peakHour: s.peakHour,
        hourlyProfile24,
        vsMedianRatio,
      };
    }

    return {
      location_id: s.location_id,
      sensor_name: s.sensor_name,
      sensor_description: s.sensor_description,
      displayName: s.displayName,
      disambiguator,
      status: s.status,
      lat: s.lat,
      lon: s.lon,
      category: s.category,
      direction_1: s.direction_1,
      direction_2: s.direction_2,
      rank: null,
      avgHourly: 0,
      avgRecent: s.avgRecent,
      avgWeekday: s.avgWeekday,
      avgWeekend: s.avgWeekend,
      weekendDiffPct: s.weekendDiffPct,
      recoveryPct: s.recoveryPct,
      recoveryMatchedMonths: s.recoveryMatchedMonths,
      shareOfNetworkPct: 0,
      cumulativeSharePct: 100,
      tier: "silent",
      validDays: s.validDays,
      recordDayDate: s.recordDayDate,
      recordDayTotal: s.recordDayTotal,
      peakHourly: s.peakHourly,
      nightSharePct: s.nightSharePct,
      dir1Avg: s.dir1Avg,
      dir2Avg: s.dir2Avg,
      dir1Pct: s.dir1Pct,
      dominantDirection: s.dominantDirection,
      peakHour: s.peakHour,
      hourlyProfile24: [],
      vsMedianRatio: null,
    };
  });

  // Hourly profile 0..23
  const hourlyMap = new Map(hourlyRes.rows.map((r) => [Number(r.hour), r]));
  const hourlyProfile: ReportHourlyPoint[] = Array.from({ length: 24 }, (_, h) => {
    const r = hourlyMap.get(h);
    return {
      hour: h,
      avgAll: r ? Number(r.avg_all) : 0,
      weekdayAvg:
        r && r.weekday_avg !== null ? Number(r.weekday_avg) : null,
      weekendAvg:
        r && r.weekend_avg !== null ? Number(r.weekend_avg) : null,
      p25: r ? Number(r.p25) : 0,
      p50: r ? Number(r.p50) : 0,
      p75: r ? Number(r.p75) : 0,
    };
  });

  const timeBands = buildTimeBands(hourlyProfile);

  let peakHour: number | null = null;
  let peakHourAvg = 0;
  let troughHour: number | null = null;
  let troughHourAvg = Infinity;
  let nightHourSum = 0;
  let allHourSum = 0;

  for (const pt of hourlyProfile) {
    allHourSum += pt.avgAll;
    if (pt.hour >= 20 || pt.hour <= 1) nightHourSum += pt.avgAll;
    if (pt.avgAll > peakHourAvg) {
      peakHourAvg = pt.avgAll;
      peakHour = pt.hour;
    }
    if (pt.avgAll < troughHourAvg) {
      troughHourAvg = pt.avgAll;
      troughHour = pt.hour;
    }
  }
  if (troughHourAvg === Infinity) troughHourAvg = 0;

  const peakToTroughRatio =
    troughHourAvg >= 1 ? round1(peakHourAvg / troughHourAvg) : null;
  const nightSharePct =
    allHourSum > 0 ? round1((nightHourSum / allHourSum) * 100) : null;

  // Day of week lookup 1..7 & Heatmap 7x24
  const dowLookup = new Map(dowRes.rows.map((r) => [Number(r.isodow), r]));
  const observedDowSet = new Set(
    dowRes.rows
      .filter((r) => Number(r.sensor_days) > 0)
      .map((r) => Number(r.isodow))
  );

  const hmLookup = new Map(
    cityHeatmapRes.rows.map((r) => [`${r.isodow}-${r.hourday}`, Number(r.avg_count)])
  );
  const heatmap7x24: HeatmapCell[] = [];
  for (let d = 1; d <= 7; d += 1) {
    const isDayObserved = observedDowSet.has(d);
    for (let h = 0; h < 24; h += 1) {
      heatmap7x24.push({
        isodow: d,
        hour: h,
        avgCount: hmLookup.get(`${d}-${h}`) ?? 0,
        avgDir1: null,
        avgDir2: null,
        observed: isDayObserved,
      });
    }
  }

  // Day of week 1..7
  const dayOfWeekProfile: ReportDowPoint[] = Array.from({ length: 7 }, (_, i) => {
    const isodow = i + 1;
    const found = dowLookup.get(isodow);
    return {
      isodow,
      label: DAY_NAMES_FR[i],
      observed: Boolean(found && found.sensor_days > 0),
      sensorDays: found ? Number(found.sensor_days) : 0,
      avgDailyPerSensor: found ? Number(found.avg_daily) : null,
    };
  });

  const hasWeekendData =
    dayOfWeekProfile.some((d) => d.isodow >= 6 && d.observed) &&
    activeRows.some((s) => s.avgWeekday !== null && s.avgWeekend !== null);

  // Recent daily series (chronological ASC)
  const recentDailySeries: ReportDailyPoint[] = [...recentDailyRes.rows]
    .reverse()
    .map((r) => ({
      date: r.date,
      isodow: Number(r.isodow),
      totalVolume: Number(r.total_volume),
      activeSensors: Number(r.valid_sensors),
      avgHourlyPerSensor: Number(r.avg_hourly),
      validDayRatePct:
        r.total_sensors_seen > 0
          ? round1((Number(r.valid_sensors) / Number(r.total_sensors_seen)) * 100)
          : 0,
      isIncomplete: Number(r.valid_sensors) === 0,
    }));

  // Network yearly history + period stages
  const networkHistory: NetworkYearPoint[] = yearlyRes.rows.map((r) => {
    const pt = chained.get(Number(r.year));
    return {
      year: Number(r.year),
      activeSensors: Number(r.active_sensors),
      avgPerSensor: Number(r.avg_per_sensor),
      totalCount: Number(r.total_count),
      coverage: Number(r.avg_coverage),
      index: pt?.index != null ? round1(pt.index) : null,
      matchedSensors: pt?.matchedSensors ?? 0,
    };
  });

  const yearsCovered = networkHistory.length;
  const { depth, label: depthLabel } = classifyDepth(
    yearsCovered,
    distinctCalendarDays,
    validCalendarDays
  );
  const hasLongitudinalHistory = yearsCovered >= 2;

  // Monthly seasonality 1..12
  const seasonLookup = new Map(
    monthlySeasonRes.rows.map((r) => [Number(r.month), r])
  );
  const monthlySeasonality: MonthlySeasonalityPoint[] = Array.from(
    { length: 12 },
    (_, i) => {
      const m = i + 1;
      const found = seasonLookup.get(m);
      return {
        month: m,
        avgHourly: found ? Number(found.avg_hourly) : 0,
        validYears: found ? Number(found.valid_years) : 0,
      };
    }
  );

  // Period comparison (Pre-COVID 2019, COVID 2020-21, Recent 2025-26)
  const periodComparison: ReportPeriodStage[] = [];
  if (hasLongitudinalHistory) {
    const stages = [
      { id: "pre_covid", label: "Pré-COVID", yearsLabel: "2019", years: [2019] },
      { id: "covid", label: "Pandémie", yearsLabel: "2020–2021", years: [2020, 2021] },
      { id: "recent", label: "Période récente", yearsLabel: "2025–2026", years: [2025, 2026] },
    ];
    for (const st of stages) {
      const rows = yearlyRes.rows.filter((r) => st.years.includes(Number(r.year)));
      if (rows.length === 0) continue;
      const avgHourly = round1(
        rows.reduce((acc, r) => acc + Number(r.avg_per_sensor), 0) / rows.length
      );
      const wdRows = rows.filter((r) => r.weekday_avg !== null);
      const weRows = rows.filter((r) => r.weekend_avg !== null);
      const idxPts = networkHistory.filter(
        (n) => st.years.includes(n.year) && n.index !== null
      );
      periodComparison.push({
        id: st.id,
        label: st.label,
        yearsLabel: st.yearsLabel,
        avgHourly,
        weekdayAvg:
          wdRows.length > 0
            ? round1(
                wdRows.reduce((a, r) => a + Number(r.weekday_avg), 0) /
                  wdRows.length
              )
            : null,
        weekendAvg:
          weRows.length > 0
            ? round1(
                weRows.reduce((a, r) => a + Number(r.weekend_avg), 0) /
                  weRows.length
              )
            : null,
        indexAvg:
          idxPts.length > 0
            ? round1(
                idxPts.reduce((a, p) => a + (p.index ?? 0), 0) / idxPts.length
              )
            : null,
      });
    }
  }

  // Recovery KPIs
  let sumCur2019 = 0;
  let sumRef2019 = 0;
  for (const s of baseSensors) {
    if (s.cmp) {
      sumCur2019 += s.cmp.avgCurrent * s.cmp.matchedMonths;
      sumRef2019 += s.cmp.avgReference * s.cmp.matchedMonths;
    }
  }
  const hasBaseline2019 = matched2019.size > 0 && sumRef2019 > 0;
  const networkRecoveryPct = hasBaseline2019
    ? round1((sumCur2019 / sumRef2019 - 1) * 100)
    : null;

  // Weekend diff KPI (volume-weighted)
  let sumWd = 0;
  let sumWe = 0;
  for (const s of activeRows) {
    if (s.avgWeekday !== null && s.avgWeekday > 0 && s.avgWeekend !== null) {
      sumWd += s.avgWeekday;
      sumWe += s.avgWeekend;
    }
  }
  const weekendDiffPct =
    hasWeekendData && sumWd > 0 ? round1(((sumWe - sumWd) / sumWd) * 100) : null;

  // Usage, peak-hour, or volume-tier segmentation
  const segments: ReportSegmentRow[] = [];
  let segmentationBasis: "usage" | "peak_hour" | "volume_tier" = "usage";

  if (hasWeekendData) {
    segmentationBasis = "usage";
    const defs: Array<{ id: "office" | "leisure" | "other"; label: string; color: string }> = [
      { id: "office", label: "Bureaux / Tertiaire (semaine)", color: "#2563eb" },
      { id: "leisure", label: "Loisirs / Commerce (week-end)", color: "#7c3aed" },
      { id: "other", label: "Mixte / Transit équilibré", color: "#d97706" },
    ];
    for (const def of defs) {
      const group = activeRows.filter((s) => s.category === def.id);
      const volSum = group.reduce((a, s) => a + s.avgHourly, 0);
      segments.push({
        id: def.id,
        label: def.label,
        color: def.color,
        sensorCount: group.length,
        sensorSharePct:
          activeRows.length > 0
            ? round1((group.length / activeRows.length) * 100)
            : 0,
        volumeSharePct:
          totalActiveHourlySum > 0
            ? round1((volSum / totalActiveHourlySum) * 100)
            : 0,
        avgHourly: group.length > 0 ? round1(volSum / group.length) : 0,
      });
    }
  } else {
    segmentationBasis = "peak_hour";
    const peakDefs = [
      {
        id: "morning",
        label: "Pic du matin (07h–11h)",
        color: "#0284c7",
        test: (h: number | null) => h !== null && h >= 7 && h <= 11,
      },
      {
        id: "midday",
        label: "Pic du midi (12h–15h)",
        color: "#d97706",
        test: (h: number | null) => h !== null && h >= 12 && h <= 15,
      },
      {
        id: "evening",
        label: "Pic fin d'après-midi / soir (16h–23h)",
        color: "#7c3aed",
        test: (h: number | null) => h !== null && (h >= 16 || h <= 6),
      },
    ];
    for (const def of peakDefs) {
      const group = activeRows.filter((s) => def.test(s.peakHour));
      const volSum = group.reduce((a, s) => a + s.avgHourly, 0);
      segments.push({
        id: def.id,
        label: def.label,
        color: def.color,
        sensorCount: group.length,
        sensorSharePct:
          activeRows.length > 0
            ? round1((group.length / activeRows.length) * 100)
            : 0,
        volumeSharePct:
          totalActiveHourlySum > 0
            ? round1((volSum / totalActiveHourlySum) * 100)
            : 0,
        avgHourly: group.length > 0 ? round1(volSum / group.length) : 0,
      });
    }

    const populatedBuckets = segments.filter((seg) => seg.sensorCount > 0).length;
    if (populatedBuckets < 2 && activeRows.length > 0) {
      segmentationBasis = "volume_tier";
      segments.length = 0;
      const tierDefs: Array<{
        id: "top20" | "mid" | "low";
        label: string;
        color: string;
      }> = [
        { id: "top20", label: "Artères majeures (Top 20 %)", color: "#b91c1c" },
        { id: "mid", label: "Axes intermédiaires", color: "#ea580c" },
        { id: "low", label: "Rues plus calmes", color: "#0284c7" },
      ];
      for (const td of tierDefs) {
        const group = sensors.filter((s) => s.tier === td.id);
        const volSum = group.reduce((a, s) => a + s.avgHourly, 0);
        segments.push({
          id: td.id,
          label: td.label,
          color: td.color,
          sensorCount: group.length,
          sensorSharePct:
            activeRows.length > 0
              ? round1((group.length / activeRows.length) * 100)
              : 0,
          volumeSharePct:
            totalActiveHourlySum > 0
              ? round1((volSum / totalActiveHourlySum) * 100)
              : 0,
          avgHourly: group.length > 0 ? round1(volSum / group.length) : 0,
        });
      }
    }
  }

  // Latest chained index
  const latestWithIndex = [...networkHistory]
    .reverse()
    .find((p) => p.index !== null);
  const allTimePeak = peakSensorRes.rows[0];
  const totalRecordedPassages = baseSensors.reduce(
    (acc, s) => acc + s.totalAllTime,
    0
  );
  const directionalSensors = sensorsRes.rows.filter(
    (s) => s.direction_1 !== null && s.direction_2 !== null
  ).length;

  const giniInfo = qualifyGini(gini);
  const archetypes = pickArchetypeSensors(
    activeRows.map((s) => ({
      location_id: s.location_id,
      sensor_description: s.displayName,
      avgHourly: s.avgHourly,
    })),
    quantiles
  );
  const activeSensorRows = sensors.filter((s) => s.avgHourly > 0);
  const topGainers2019: ReportMoverRow[] = hasBaseline2019
    ? activeSensorRows
        .filter((s) => s.recoveryPct !== null && s.recoveryPct > 0)
        .sort((a, b) => (b.recoveryPct ?? 0) - (a.recoveryPct ?? 0))
        .slice(0, 3)
        .map((s) => ({
          location_id: s.location_id,
          sensor_description: s.displayName,
          avgHourly: s.avgHourly,
          recoveryPct: s.recoveryPct ?? 0,
          matchedMonths: s.recoveryMatchedMonths ?? 0,
        }))
    : [];
  const topDecliners2019: ReportMoverRow[] = hasBaseline2019
    ? activeSensorRows
        .filter((s) => s.recoveryPct !== null && s.recoveryPct < 0)
        .sort((a, b) => (a.recoveryPct ?? 0) - (b.recoveryPct ?? 0))
        .slice(0, 3)
        .map((s) => ({
          location_id: s.location_id,
          sensor_description: s.displayName,
          avgHourly: s.avgHourly,
          recoveryPct: s.recoveryPct ?? 0,
          matchedMonths: s.recoveryMatchedMonths ?? 0,
        }))
    : [];

  // Cross-city benchmark
  const allNightPeakMap = new Map(
    allCitiesNightPeakRes.rows.map((r) => [r.city, r])
  );
  const benchmarkByCity = new Map<
    string,
    Array<{ avg: number; validDays: number; peak: number }>
  >();
  for (const r of allSensorsBenchmarkRes.rows) {
    const list = benchmarkByCity.get(r.city) ?? [];
    const avg = Number(r.avg_recent ?? r.avg_all_time ?? 0);
    list.push({
      avg: r.valid_days > 0 ? avg : 0,
      validDays: Number(r.valid_days ?? 0),
      peak: Number(r.peak_hourly ?? 0),
    });
    benchmarkByCity.set(r.city, list);
  }

  const crossCityBenchmark: ReportCityBenchmarkRow[] = CITY_ORDER.map((cId) => {
    const cfg = CITIES[cId];
    const q = qualityMap.get(cId);
    const list = benchmarkByCity.get(cId) ?? [];
    const active = list.filter((x) => x.avg > 0 && x.validDays > 0);
    const vols = active.map((x) => x.avg);
    const med = median(vols) ?? 0;
    const mean =
      vols.length > 0 ? vols.reduce((a, b) => a + b, 0) / vols.length : 0;
    const np = allNightPeakMap.get(cId);
    const distDays = Number(q?.distinct_days ?? 0);
    const paretoCity = computeParetoCurve(vols);

    let note = "Données en attente";
    if (distDays >= 365) {
      note = "Série 18 ans (moy. récente 2025–2026)";
    } else if (distDays > 0) {
      note =
        cId === "lyon"
          ? `Instantané ${distDays} j ouvrés (déc. 2026)`
          : `Instantané ${distDays} j fin d'année (déc. 2025)`;
    }

    return {
      cityId: cId,
      name: cfg.name,
      country: cfg.country,
      installedSensors: list.length,
      activeSensors: active.length,
      activeRatePct:
        list.length > 0 ? round1((active.length / list.length) * 100) : 0,
      rawRows: Number(q?.raw_rows ?? 0),
      distinctDays: distDays,
      firstDate: q?.min_date ?? null,
      lastDate: q?.max_date ?? null,
      avgHourly: round1(mean),
      medianHourly: round1(med),
      peakHourly: active.reduce((m, x) => Math.max(m, x.peak), 0),
      top20SharePct: paretoCity.top20PctSharePct,
      gini: computeGini(vols),
      nightSharePct:
        np?.night_share_pct != null ? round1(np.night_share_pct) : null,
      peakHour: np?.peak_hour ?? null,
      comparabilityNote: note,
    };
  });

  const etlMap = new Map(etlRes.rows.map((r) => [r.city, r]));
  const curEtl = etlMap.get(city);

  const findings = generateFindings({
    cityName: cityCfg.name,
    depth,
    distinctDays: distinctCalendarDays,
    validCalendarDays,
    incompleteCalendarDays,
    installedSensors: sensors.length,
    activeSensors: activeRows.length,
    silentSensorsCount: silentRows.length,
    directionalSensors,
    gini,
    giniLabel: giniInfo.label,
    top20SharePct: pareto.top20PctSharePct,
    top5SharePct: pareto.top5SharePct,
    sensors,
    peakHour,
    peakHourAvg: round1(peakHourAvg),
    troughHour,
    troughHourAvg: round1(troughHourAvg),
    peakToTroughRatio,
    nightSharePct,
    hasBaseline2019,
    networkRecoveryPct,
    comparisonWindowLabel: window?.label ?? null,
    latestChainedIndex: latestWithIndex?.index ?? null,
    indexBaseYear,
    hasWeekendData,
    weekendDiffPct,
    validDayRatePct,
    partialValidDays: partialValidDays20to23h,
  });

  const brief = buildExecutiveBrief({
    cityName: cityCfg.name,
    scope: {
      depth,
      activeSensors: activeRows.length,
      installedSensors: sensors.length,
      silentSensors: silentRows.length,
      validCalendarDays,
      incompleteCalendarDays,
      yearsCovered,
      hasWeekendData,
      hasBaseline2019,
      firstDate,
      lastDate,
    },
    quantiles,
    gini,
    giniLabel: giniInfo.label,
    top20SharePct: pareto.top20PctSharePct,
    top5SharePct: pareto.top5SharePct,
    peakHour,
    peakHourAvg: round1(peakHourAvg),
    nightSharePct,
    networkRecoveryPct,
    top1: activeSensorRows[0],
    timeBands,
    benchmarkRows: crossCityBenchmark,
  });

  const recommendations = buildRecommendations({
    cityName: cityCfg.name,
    scope: {
      activeSensors: activeRows.length,
      installedSensors: sensors.length,
      silentSensors: silentRows.length,
      hasWeekendData,
      hasBaseline2019,
      incompleteCalendarDays,
    },
    top5SharePct: pareto.top5SharePct,
    peakHour,
    timeBands,
    topGainers: topGainers2019,
    topDecliners: topDecliners2019,
    top1: activeSensorRows[0],
  });

  const activeSensorRatePct =
    sensors.length > 0 ? round1((activeRows.length / sensors.length) * 100) : 0;
  const directionalSensorRatePct =
    sensors.length > 0
      ? round1((directionalSensors / sensors.length) * 100)
      : 0;
  const confidence = computeDataConfidence({
    yearsCovered,
    validCalendarDays,
    observedDowCount: observedDowSet.size,
    activeSensorRatePct,
    validDayRatePct,
  });

  const methodology: string[] = [
    "Passages comptés vs personnes uniques : chaque capteur mesure des franchissements horaires cumulés sur son trottoir (un passant traversant trois rues équipées compte pour trois passages).",
    `Journées retenues (≥ 20 h publiées) : seules les journées complètes comptant au moins 20 heures d'activité et un volume positif entrent dans les moyennes${
      incompleteCalendarDays > 0
        ? ` (${formatFrNumber(incompleteCalendarDays)} ${
            incompleteCalendarDays > 1
              ? "journées calendaires incomplètes ou en cours"
              : "journée calendaire incomplète ou en cours"
          } sur ${formatFrNumber(distinctCalendarDays)} ${
            incompleteCalendarDays > 1
              ? "ont donc été écartées"
              : "a donc été écartée"
          })`
        : ""
    }.`,
  ];
  if (partialValidDays20to23h > 0) {
    methodology.push(
      `Heures nocturnes à zéro : sur ${formatFrNumber(partialValidDays20to23h)} journées de 20 à 23 h publiées${
        hasLongitudinalHistory ? " (notamment après 2023)" : ""
      }, les heures creuses absentes des exports Open Data sont réintégrées à 0 en divisant le total journalier par 24.`
    );
  }
  if (hasLongitudinalHistory) {
    methodology.push(
      "Indice à panel constant (base 100) : la courbe pluriannuelle enchaîne uniquement des capteurs actifs sur les mêmes mois d'une année sur l'autre, afin que l'installation de nouveaux capteurs ne fausse pas la tendance."
    );
  }
  if (hasBaseline2019) {
    methodology.push(
      "Comparaison 2019 : calculée rue par rue sur les 12 derniers mois complets face aux mêmes mois calendaires de 2019 (minimum 6 mois communs), puis pondérée par le volume."
    );
  }
  if (depth === "snapshot") {
    methodology.push(
      `Portée instantanée (${cityCfg.name}) : les moyennes reflètent uniquement les ${validCalendarDays} jour${validCalendarDays > 1 ? "s" : ""} complet${validCalendarDays > 1 ? "s" : ""} présents en base${!hasWeekendData ? " (jours ouvrés uniquement)" : ""}, sans extrapolation saisonnière ni annuelle.`
    );
  }
  methodology.push(
    "Concentration spatiale (Pareto & Gini) : l'indice de Gini (0 = flux réparti également sur toutes les rues ; 1 = tout sur un seul point) et la courbe de Pareto classent les capteurs actifs du plus fréquenté au plus calme."
  );

  const response: CityReportResponse = {
    scope: {
      city,
      cityName: cityCfg.name,
      country: cityCfg.country,
      dataSourceLabel: cityCfg.dataSourceLabel,
      timeZone: cityCfg.timeZone,
      generatedAt: new Date().toISOString(),
      installedSensors: sensors.length,
      activeSensors: activeRows.length,
      silentSensors: silentRows.length,
      directionalSensors,
      rawRows,
      validSensorDays,
      invalidSensorDays,
      validDayRatePct,
      firstDate,
      lastDate,
      distinctCalendarDays,
      validCalendarDays,
      incompleteCalendarDays,
      hemisphere,
      yearsCovered,
      depth,
      depthLabel,
      hasLongitudinalHistory,
      hasWeekendData,
      hasBaseline2019,
    },
    kpis: {
      avgHourlyPerSensor: quantiles.mean,
      medianHourlyPerSensor: quantiles.median,
      p90HourlyPerSensor: quantiles.p90,
      estimatedDailyNetworkVolume: Math.round(totalActiveHourlySum * 24),
      totalRecordedPassages,
      gini,
      giniQualification: giniInfo.label,
      top20PctSharePct: pareto.top20PctSharePct,
      top5SharePct: pareto.top5SharePct,
      peakHour,
      peakHourAvg: round1(peakHourAvg),
      troughHour,
      troughHourAvg: round1(troughHourAvg),
      peakToTroughRatio,
      nightSharePct,
      networkRecoveryPct,
      recoveryMatchedSensors: matched2019.size,
      comparisonWindowLabel: window?.label ?? null,
      latestChainedIndex: latestWithIndex?.index ?? null,
      indexBaseYear,
      weekendDiffPct,
      allTimePeakHourly: allTimePeak ? Number(allTimePeak.peak_hourly) : null,
      allTimePeakSensor: allTimePeak?.sensor_description ?? null,
      allTimePeakYear: allTimePeak ? Number(allTimePeak.year) : null,
    },
    brief,
    findings,
    recommendations,
    sensors,
    temporal: {
      hourlyProfile,
      timeBands,
      dayOfWeekProfile,
      heatmap7x24,
      recentDailySeries,
      networkHistory,
      monthlySeasonality,
      periodComparison,
    },
    distribution: {
      quantiles,
      histogram,
      paretoCurve: pareto.points,
      segments,
      segmentationBasis,
      archetypes,
      topGainers2019,
      topDecliners2019,
    },
    crossCityBenchmark,
    dataQuality: {
      rawRows,
      validSensorDays,
      invalidSensorDays,
      validDayRatePct,
      partialValidDays20to23h,
      partialValidRatePct,
      activeSensorRatePct,
      directionalSensorRatePct,
      silentSensors: silentRows.map((s) => ({
        location_id: s.location_id,
        sensor_name: s.sensor_name,
        sensor_description: s.displayName,
        status: s.status,
      })),
      lastEtlStatus: curEtl?.status ?? null,
      lastEtlAt: curEtl?.finished_at ?? null,
      lastEtlRows:
        curEtl?.rows_upserted != null ? Number(curEtl.rows_upserted) : null,
      lastEtlWarning: curEtl?.warnings ?? null,
      confidence,
    },
    methodology,
  };

  reportCache.set(city, { data: response, expiresAt: now + 5 * 60 * 1000 });
  return response;
}
