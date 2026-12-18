"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileText,
  HelpCircle,
  Info,
  Loader2,
  MapPin,
  Printer,
  Search,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import {
  NetworkTrendChart,
  SeasonalityChart,
  WeeklyHeatmapChart,
} from "@/components/AnalyticsCharts";
import CitySwitcher from "@/components/CitySwitcher";
import {
  CrossCityComparisonChart,
  DistributionHistogramChart,
  DowProfileChart,
  ParetoLorenzChart,
  RecentDailyChart,
  CityDiurnalBandChart,
  SensorMiniCompareChart,
  TimeBandBreakdownBar,
} from "@/components/ReportCharts";
import ReportMap2D from "@/components/ReportMap2D";
import { DEFAULT_CITY_ID, resolveCityId, type CityId } from "@/lib/cities";
import { translateDirectionLabel } from "@/lib/report-math";
import { getSensorCategoryMeta } from "@/lib/sensor-category";
import type { CityReportResponse, ReportSensorRow } from "@/types/report";

const emptySubscribe = () => () => {};

type SortKey =
  | "rank"
  | "name"
  | "avgHourly"
  | "shareOfNetworkPct"
  | "avgWeekday"
  | "avgWeekend"
  | "recoveryPct"
  | "validDays"
  | "peakHourly";

type FilterPreset = "all" | "active" | "top20" | "office" | "leisure" | "silent";

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString("fr-FR");
}

function formatDecimalFr(n: number, digits = 1): string {
  return n.toFixed(digits).replace(".", ",");
}

function formatDateFr(iso: string | null): string {
  if (!iso) return "—";
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  const d = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatSignedPct(val: number | null): string {
  if (val === null) return "—";
  const rounded = Math.round(val);
  return `${rounded > 0 ? "+" : ""}${rounded} %`;
}

function csvEscape(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes(";")) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

function exportSensorsCsv(report: CityReportResponse) {
  const headers = [
    "location_id",
    "rank",
    "sensor_name",
    "sensor_description",
    "status",
    "category",
    "tier",
    "avg_hourly",
    "share_of_network_pct",
    "cumulative_share_pct",
    "avg_weekday",
    "avg_weekend",
    "weekend_diff_pct",
    "recovery_vs_2019_pct",
    "valid_days",
    "peak_hourly",
    "peak_hour",
    "night_share_pct",
    "direction_1",
    "direction_2",
    "dir1_pct",
    "record_day_date",
    "record_day_total",
    "lat",
    "lon",
  ];
  const lines = [headers.join(",")];
  for (const s of report.sensors) {
    lines.push(
      [
        s.location_id,
        s.rank ?? "",
        csvEscape(s.sensor_name),
        csvEscape(s.sensor_description),
        csvEscape(s.status),
        s.category,
        s.tier,
        s.avgHourly,
        s.shareOfNetworkPct,
        s.cumulativeSharePct,
        s.avgWeekday ?? "",
        s.avgWeekend ?? "",
        s.weekendDiffPct ?? "",
        s.recoveryPct ?? "",
        s.validDays,
        s.peakHourly ?? "",
        s.peakHour ?? "",
        s.nightSharePct ?? "",
        csvEscape(s.direction_1),
        csvEscape(s.direction_2),
        s.dir1Pct ?? "",
        s.recordDayDate ?? "",
        s.recordDayTotal ?? "",
        s.lat,
        s.lon,
      ].join(",")
    );
  }
  const blob = new Blob(["\uFEFF" + lines.join("\n")], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `rapport-pietons-${report.scope.city}-${report.scope.lastDate ?? "export"}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const SECTION_LINKS = [
  { id: "sec-synthese", label: "Synthèse" },
  { id: "sec-carte", label: "Où ? (Carte)" },
  { id: "sec-rythmes", label: "Quand ?" },
  { id: "sec-distribution", label: "Quelles rues ?" },
  { id: "sec-registre", label: "Registre" },
  { id: "sec-benchmark", label: "Villes" },
  { id: "sec-qualite", label: "Fiabilité" },
];

const GLOSSARY_ITEMS = [
  {
    term: "Passage vs piéton unique",
    desc: "Les capteurs comptent des passages sur un trottoir : une même personne passant devant 3 capteurs génère 3 passages.",
  },
  {
    term: "Moyenne vs Médiane (rue typique)",
    desc: "La moyenne est tirée vers le haut par quelques artères géantes ; la médiane indique le trafic exact de la rue située au milieu du classement.",
  },
  {
    term: "Bande P25–P75 & seuil P90",
    desc: "La bande grise P25–P75 encadre la moitié centrale des rues. P90 désigne le seuil au-dessus duquel se trouvent les 10 % de rues les plus fréquentées.",
  },
  {
    term: "Pareto & Indice de Gini",
    desc: "Mesurent la concentration spatiale. Un Gini proche de 0 signifie que toutes les rues se valent ; au-delà de 0,45, une minorité de pôles concentre l'essentiel des piétons.",
  },
  {
    term: "Journée complète (≥ 20 h)",
    desc: "Toute journée ayant moins de 20 heures publiées (panne ou journée encore en cours) est exclue des moyennes pour ne pas les tirer artificiellement vers le bas.",
  },
  {
    term: "Panel constant (Base 100)",
    desc: "Pour comparer deux années sans biais lié à la pose de nouveaux capteurs, l'indice ne compare que les rues déjà mesurées aux mêmes mois l'année précédente.",
  },
];

function InfoTooltip({
  text,
  align = "center",
}: {
  text: string;
  align?: "center" | "left" | "right";
}) {
  const posClass =
    align === "right"
      ? "right-0"
      : align === "left"
        ? "left-0"
        : "left-1/2 -translate-x-1/2";
  return (
    <span className="group relative inline-flex items-center align-middle print:hidden">
      <button
        type="button"
        aria-label={text}
        className="inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full text-zinc-400 transition hover:bg-zinc-200/70 hover:text-zinc-800 focus:text-zinc-800 focus:outline-none"
      >
        <HelpCircle className="h-3.5 w-3.5" />
      </button>
      <span
        role="tooltip"
        className={`pointer-events-none invisible absolute bottom-full z-30 mb-1.5 w-64 ${posClass} rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-[11px] leading-snug font-normal tracking-normal normal-case text-white opacity-0 shadow-lg transition group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100`}
      >
        {text}
      </span>
    </span>
  );
}

function TakeawayStrip({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-teal-200/90 bg-teal-50/70 px-3.5 py-2 text-xs leading-relaxed text-teal-950">
      <strong className="font-semibold">Ce qu&apos;il faut retenir :</strong>{" "}
      {text}
    </div>
  );
}

export default function CityAnalystReport() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const selectedCity = isClient
    ? resolveCityId(searchParams.get("city"))
    : DEFAULT_CITY_ID;

  const [report, setReport] = useState<CityReportResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedSensorId, setSelectedSensorId] = useState<number | null>(null);
  const [compareSensorId, setCompareSensorId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [filterPreset, setFilterPreset] = useState<FilterPreset>("all");
  const [sortKey, setSortKey] = useState<SortKey>("avgHourly");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [showSilentList, setShowSilentList] = useState<boolean>(false);
  const [showGlossary, setShowGlossary] = useState<boolean>(false);
  const [copiedBrief, setCopiedBrief] = useState<boolean>(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [activeSection, setActiveSection] = useState<string>("sec-synthese");
  const [scrollProgress, setScrollProgress] = useState<number>(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const handleScroll = () => {
      const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
      const pct = Math.min(
        100,
        Math.max(0, Math.round((el.scrollTop / maxScroll) * 100))
      );
      setScrollProgress(pct);

      const containerTop = el.getBoundingClientRect().top;
      let currentId = SECTION_LINKS[0].id;
      for (const sec of SECTION_LINKS) {
        const node = document.getElementById(sec.id);
        if (!node) continue;
        if (node.getBoundingClientRect().top - containerTop <= 140) {
          currentId = sec.id;
        }
      }
      setActiveSection(currentId);
    };

    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => el.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    async function loadReport() {
      await Promise.resolve();
      if (!active || controller.signal.aborted) return;
      setLoading(true);
      setError(null);

      try {
        const res = await fetch(
          `/api/report?city=${encodeURIComponent(selectedCity)}`,
          { signal: controller.signal }
        );
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload.error || `Erreur API (${res.status})`);
        }
        const json = (await res.json()) as CityReportResponse;
        if (!active || controller.signal.aborted) return;
        setReport(json);
        const firstActive = json.sensors.find((s) => s.avgHourly > 0);
        setSelectedSensorId(firstActive?.location_id ?? null);
      } catch (err) {
        if ((err as Error).name === "AbortError" || !active) return;
        setError(
          err instanceof Error
            ? err.message
            : "Impossible de charger le rapport"
        );
      } finally {
        if (active && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void loadReport();

    return () => {
      active = false;
      controller.abort();
    };
  }, [selectedCity]);

  const handleCityChange = useCallback(
    (nextCity: CityId) => {
      if (nextCity === selectedCity) return;
      setSelectedSensorId(null);
      setCompareSensorId(null);
      setCopiedBrief(false);
      setSearchQuery("");
      setFilterPreset("all");
      setSortKey("avgHourly");
      setSortDir("desc");
      const params = new URLSearchParams(searchParams.toString());
      if (nextCity === "melbourne") params.delete("city");
      else params.set("city", nextCity);
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [selectedCity, searchParams, pathname, router]
  );

  const handleCopyBrief = useCallback(async () => {
    if (!report) return;
    const top3 = report.sensors
      .filter((s) => s.avgHourly > 0)
      .slice(0, 3)
      .map(
        (s, i) =>
          `${i + 1}. ${s.displayName}${s.disambiguator ? ` (${s.disambiguator})` : ""} : ${formatNumber(s.avgHourly)}/h (${formatDecimalFr(s.shareOfNetworkPct)} %)`
      )
      .join("\n");
    const text = [
      `Rapport Piéton — ${report.scope.cityName} (${formatDateFr(report.scope.firstDate)} → ${formatDateFr(report.scope.lastDate)})`,
      `Fiabilité des données : ${report.dataQuality.confidence.label} (${report.dataQuality.confidence.score}/100)`,
      "",
      report.brief.headline,
      ...report.brief.paragraphs,
      "",
      `Chiffres clés : Moy. ${formatNumber(report.kpis.avgHourlyPerSensor)}/h · Médiane ${formatNumber(report.kpis.medianHourlyPerSensor)}/h · Top 20 % = ${formatDecimalFr(report.kpis.top20PctSharePct)} % (Gini ${formatDecimalFr(report.kpis.gini, 2)})`,
      top3 ? `\nTop 3 des rues :\n${top3}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    try {
      await navigator.clipboard.writeText(text);
      setCopiedBrief(true);
      setTimeout(() => setCopiedBrief(false), 2000);
    } catch {
      // Clipboard unavailable
    }
  }, [report]);

  const scrollToSection = useCallback((id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const handleSort = useCallback(
    (key: SortKey) => {
      if (sortKey === key) {
        setSortDir((d) => (d === "desc" ? "asc" : "desc"));
      } else {
        setSortKey(key);
        setSortDir(key === "rank" || key === "name" ? "asc" : "desc");
      }
    },
    [sortKey]
  );

  const selectedSensor = useMemo<ReportSensorRow | null>(() => {
    if (!report || selectedSensorId === null) return null;
    return report.sensors.find((s) => s.location_id === selectedSensorId) ?? null;
  }, [report, selectedSensorId]);

  const activeCompareCandidates = useMemo(() => {
    if (!report) return [];
    return report.sensors.filter(
      (s) =>
        s.avgHourly > 0 &&
        s.hourlyProfile24.length === 24 &&
        s.location_id !== selectedSensorId
    );
  }, [report, selectedSensorId]);

  const compareTarget = useMemo(() => {
    if (!report || compareSensorId === null || compareSensorId === selectedSensorId) {
      return null;
    }
    return (
      report.sensors.find(
        (s) => s.location_id === compareSensorId && s.hourlyProfile24.length === 24
      ) ?? null
    );
  }, [report, compareSensorId, selectedSensorId]);

  const top10Sensors = useMemo(() => {
    if (!report) return [];
    return report.sensors.filter((s) => s.avgHourly > 0).slice(0, 10);
  }, [report]);

  const directionalTop6 = useMemo(() => {
    if (!report) return [];
    return report.sensors
      .filter((s) => s.avgHourly > 0 && s.dir1Pct !== null)
      .slice(0, 6);
  }, [report]);

  const filteredSensors = useMemo(() => {
    if (!report) return [];
    const q = searchQuery.trim().toLowerCase();
    const list = report.sensors.filter((s) => {
      if (filterPreset === "active" && s.avgHourly <= 0) return false;
      if (filterPreset === "top20" && s.tier !== "top20") return false;
      if (filterPreset === "office" && s.category !== "office") return false;
      if (filterPreset === "leisure" && s.category !== "leisure") return false;
      if (filterPreset === "silent" && s.tier !== "silent") return false;
      if (q) {
        const hay = `${s.displayName} ${s.sensor_description} ${s.sensor_name} ${s.disambiguator ?? ""} ${s.location_id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const mult = sortDir === "desc" ? -1 : 1;
    return [...list].sort((a, b) => {
      if (sortKey === "name") {
        return a.displayName.localeCompare(b.displayName) * mult;
      }
      const valA =
        sortKey === "rank"
          ? a.rank ?? 999999
          : (a[sortKey] ?? -999999);
      const valB =
        sortKey === "rank"
          ? b.rank ?? 999999
          : (b[sortKey] ?? -999999);
      return (Number(valA) - Number(valB)) * mult;
    });
  }, [report, searchQuery, filterPreset, sortKey, sortDir]);

  const maxSensorAvg = useMemo(
    () => Math.max(1, ...(report?.sensors.map((s) => s.avgHourly) ?? [1])),
    [report]
  );

  const showWeekendCol = Boolean(report?.scope.hasWeekendData);
  const showRecoveryCol = Boolean(report?.scope.hasBaseline2019);

  return (
    <div
      ref={scrollRef}
      id="report-scroll-container"
      className="h-screen w-full overflow-y-auto bg-[#f6f6f4] pb-24 text-zinc-900 print:h-auto print:overflow-visible print:bg-white print:pb-0"
    >
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-20 border-b border-zinc-200 bg-white/95 backdrop-blur-md print:hidden">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-zinc-900 text-white">
                <FileText className="h-3.5 w-3.5" />
              </span>
              <div>
                <div className="text-[11px] font-bold tracking-wider text-zinc-900 uppercase">
                  Rapport Data Analyste
                </div>
                <div className="text-[10px] text-zinc-500">
                  Analyse urbaine &amp; carte 2D
                </div>
              </div>
            </div>

            <div className="w-[248px]">
              <CitySwitcher
                selectedCity={selectedCity}
                onSelectCity={handleCityChange}
              />
            </div>
          </div>

          <nav
            aria-label="Sommaire du rapport"
            className="hidden items-center gap-1 lg:flex"
          >
            {SECTION_LINKS.map((sec) => {
              const isAct = activeSection === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => scrollToSection(sec.id)}
                  className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-semibold transition ${
                    isAct
                      ? "bg-zinc-900 text-white shadow-xs"
                      : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"
                  }`}
                >
                  {sec.label}
                </button>
              );
            })}
          </nav>

          <div data-onboarding="report-export" className="flex items-center gap-2">
            {loading && <Loader2 className="h-4 w-4 animate-spin text-zinc-500" />}
            <button
              type="button"
              disabled={!report}
              onClick={() => report && exportSensorsCsv(report)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-zinc-800 transition hover:border-zinc-900 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Exporter CSV</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-zinc-900 px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-zinc-800"
            >
              <Printer className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Imprimer / PDF</span>
            </button>
          </div>
        </div>
        <div className="h-[2px] w-full bg-zinc-100">
          <div
            className="h-full bg-zinc-900 transition-[width] duration-150"
            style={{ width: `${scrollProgress}%` }}
          />
        </div>
      </header>

      {/* Main Report Body */}
      <main className="mx-auto max-w-7xl space-y-8 px-4 py-6 sm:px-6">
        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            {error}
          </div>
        )}

        {!report && loading ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-zinc-200 bg-white py-24">
            <Loader2 className="h-7 w-7 animate-spin text-zinc-800" />
            <p className="text-sm font-medium text-zinc-600">
              Calcul des indicateurs analytiques en cours depuis PostgreSQL…
            </p>
          </div>
        ) : report ? (
          <>
            {/* -------------------------------------------------------------- */}
            {/* EXECUTIVE HEADER & KPIs                                        */}
            {/* -------------------------------------------------------------- */}
            <section
              id="sec-synthese"
              className="report-section rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs sm:p-6"
            >
              <div data-onboarding="report-summary" className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-200 pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-zinc-900 px-2 py-0.5 text-[10px] font-bold tracking-wider text-white uppercase">
                      {report.scope.country}
                    </span>
                    <span
                      className={`rounded-md border px-2 py-0.5 text-[10.5px] font-semibold ${
                        report.scope.depth === "longitudinal"
                          ? "border-teal-200 bg-teal-50 text-teal-800"
                          : "border-amber-200 bg-amber-50 text-amber-800"
                      }`}
                    >
                      {report.scope.depthLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => scrollToSection("sec-qualite")}
                      title={report.dataQuality.confidence.summary}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-semibold transition hover:opacity-85 ${
                        report.dataQuality.confidence.level === "high"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                          : report.dataQuality.confidence.level === "medium"
                            ? "border-amber-200 bg-amber-50 text-amber-800"
                            : "border-orange-200 bg-orange-50 text-orange-800"
                      }`}
                    >
                      <ShieldCheck className="h-3 w-3" />
                      {report.dataQuality.confidence.label} ({report.dataQuality.confidence.score}/100)
                    </button>
                  </div>
                  <h1 className="mt-2 text-2xl font-bold tracking-tight text-zinc-950 sm:text-3xl">
                    Rapport d&apos;Analyse Piétonne — {report.scope.cityName}
                  </h1>
                  <p className="mt-1 text-xs text-zinc-600 sm:text-sm">
                    Source : <strong>{report.scope.dataSourceLabel}</strong> · Fenêtre observée :{" "}
                    <span className="font-mono font-semibold text-zinc-900">
                      {formatDateFr(report.scope.firstDate)} → {formatDateFr(report.scope.lastDate)}
                    </span>{" "}
                    · {formatNumber(report.scope.rawRows)} observations horaires agrégées
                  </p>
                </div>

                <div className="text-right font-mono text-[11px] text-zinc-500 tabular-nums">
                  <div>
                    Capteurs actifs :{" "}
                    <strong className="text-zinc-900">
                      {report.scope.activeSensors}/{report.scope.installedSensors}
                    </strong>
                  </div>
                  <div>
                    Jours complets (≥ 20 h) :{" "}
                    <strong className="text-zinc-900">
                      {formatNumber(report.scope.validSensorDays)}
                    </strong>{" "}
                    ({formatDecimalFr(report.scope.validDayRatePct)} %)
                  </div>
                </div>
              </div>

              {/* Plain-French 30-second Executive Brief */}
              <div className="report-card mt-4 rounded-xl border border-zinc-200 border-l-4 border-l-zinc-900 bg-zinc-50/90 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[10.5px] font-bold tracking-wider text-zinc-600 uppercase">
                    En bref (30 secondes de lecture)
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyBrief}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2 py-1 text-[10.5px] font-semibold text-zinc-700 transition hover:border-zinc-900 hover:text-zinc-950 print:hidden"
                  >
                    {copiedBrief ? (
                      <>
                        <Check className="h-3 w-3 text-teal-700" />
                        <span className="text-teal-700">Copié</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>Copier la synthèse</span>
                      </>
                    )}
                  </button>
                </div>
                <p className="mt-1 text-sm leading-snug font-bold text-zinc-950 sm:text-base">
                  {report.brief.headline}
                </p>
                <div className="mt-2 space-y-1.5 text-xs leading-relaxed text-zinc-700">
                  {report.brief.paragraphs.map((p, idx) => (
                    <p key={idx}>{p}</p>
                  ))}
                </div>
              </div>

              {/* 6 Headline KPIs (proportional display figures) */}
              <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
                <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5">
                  <div className="flex items-center justify-between gap-1 text-[10px] font-bold tracking-wider text-zinc-500 uppercase">
                    <span>Fréquentation moyenne</span>
                    <InfoTooltip
                      align="left"
                      text="Moyenne horaire sur tous les capteurs actifs. La rue typique (médiane) reflète le milieu du classement sans être tirée vers le haut par les très grands boulevards ; P90 est le seuil des 10 % de rues les plus animées."
                    />
                  </div>
                  <div className="mt-1 text-2xl font-bold tracking-tight text-zinc-950">
                    {formatNumber(report.kpis.avgHourlyPerSensor)}
                    <span className="ml-1 text-xs font-medium text-zinc-500">/h</span>
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-600 tabular-nums">
                    Rue typique : {formatNumber(report.kpis.medianHourlyPerSensor)}/h · P90 :{" "}
                    {formatNumber(report.kpis.p90HourlyPerSensor)}/h
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5">
                  <div className="flex items-center justify-between gap-1 text-[10px] font-bold tracking-wider text-zinc-500 uppercase">
                    <span>Passages comptés / jour</span>
                    <InfoTooltip text="Total des franchissements détectés en 24 h devant l'ensemble des capteurs actifs. Attention : ce sont des passages, pas des personnes uniques (un piéton traversant 3 rues compte 3 fois)." />
                  </div>
                  <div className="mt-1 text-2xl font-bold tracking-tight text-zinc-950">
                    {formatNumber(report.kpis.estimatedDailyNetworkVolume)}
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-600 tabular-nums">
                    Passages cumulés (≠ personnes uniques)
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5">
                  <div className="flex items-center justify-between gap-1 text-[10px] font-bold tracking-wider text-zinc-500 uppercase">
                    <span>Part des 20 % clés</span>
                    <InfoTooltip text="Indique si les piétons sont concentrés sur quelques artères. L'indice de Gini va de 0 (flux égal partout) à 1 (tout au même endroit)." />
                  </div>
                  <div className="mt-1 text-2xl font-bold tracking-tight text-red-700">
                    {report.kpis.top20PctSharePct.toFixed(1)}%
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-600 tabular-nums">
                    {report.kpis.giniQualification} (Gini {report.kpis.gini.toFixed(2)})
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5">
                  <div className="text-[10px] font-bold tracking-wider text-zinc-500 uppercase">
                    Heure de pointe &amp; soirée
                  </div>
                  <div className="mt-1 text-2xl font-bold tracking-tight text-zinc-950">
                    {report.kpis.peakHour !== null
                      ? `${String(report.kpis.peakHour).padStart(2, "0")}:00`
                      : "—"}
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-600 tabular-nums">
                    {formatNumber(report.kpis.peakHourAvg)}/h · Soirée &amp; nuit (20h–02h){" "}
                    {report.kpis.nightSharePct !== null
                      ? `${report.kpis.nightSharePct.toFixed(1)}%`
                      : "—"}
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5">
                  <div className="flex items-center justify-between gap-1 text-[10px] font-bold tracking-wider text-zinc-500 uppercase">
                    <span>
                      {report.scope.hasBaseline2019
                        ? "Évolution vs 2019"
                        : "Capteurs actifs"}
                    </span>
                    {report.scope.hasBaseline2019 && (
                      <InfoTooltip
                        align="right"
                        text="Évolution mesurée uniquement sur les capteurs et mois présents en 2019 et aujourd'hui (base 100 = 2019)."
                      />
                    )}
                  </div>
                  <div
                    className={`mt-1 text-2xl font-bold tracking-tight ${
                      report.scope.hasBaseline2019
                        ? (report.kpis.networkRecoveryPct ?? 0) >= 0
                          ? "text-teal-700"
                          : "text-orange-600"
                        : "text-zinc-950"
                    }`}
                  >
                    {report.scope.hasBaseline2019
                      ? formatSignedPct(report.kpis.networkRecoveryPct)
                      : `${report.dataQuality.activeSensorRatePct.toFixed(0)}%`}
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-600 tabular-nums">
                    {report.scope.hasBaseline2019
                      ? `À rues comparables · Indice ${report.kpis.latestChainedIndex?.toFixed(1) ?? "—"}`
                      : `${report.scope.activeSensors} actifs · ${report.scope.silentSensors} silencieux`}
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5">
                  <div className="text-[10px] font-bold tracking-wider text-zinc-500 uppercase">
                    Record horaire mesuré
                  </div>
                  <div className="mt-1 text-2xl font-bold tracking-tight text-zinc-950">
                    {report.kpis.allTimePeakHourly !== null
                      ? formatNumber(report.kpis.allTimePeakHourly)
                      : "—"}
                    <span className="ml-1 text-xs font-medium text-zinc-500">/h</span>
                  </div>
                  <div className="mt-1 truncate text-[11px] text-zinc-600" title={report.kpis.allTimePeakSensor ?? ""}>
                    {report.kpis.allTimePeakSensor ?? "—"}
                    {report.kpis.allTimePeakYear ? ` (${report.kpis.allTimePeakYear})` : ""}
                  </div>
                </div>
              </div>

              {/* Collapsible Glossary */}
              <div className="mt-4 rounded-xl border border-zinc-200 bg-white print:hidden">
                <button
                  type="button"
                  onClick={() => setShowGlossary((v) => !v)}
                  className="flex w-full cursor-pointer items-center justify-between px-3.5 py-2.5 text-left text-xs font-semibold text-zinc-800 hover:bg-zinc-50"
                >
                  <span className="inline-flex items-center gap-2">
                    <BookOpen className="h-3.5 w-3.5 text-zinc-600" />
                    Guide de lecture — 6 notions clés expliquées simplement
                  </span>
                  {showGlossary ? (
                    <ChevronUp className="h-4 w-4 text-zinc-500" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-zinc-500" />
                  )}
                </button>
                {showGlossary && (
                  <div className="grid grid-cols-1 gap-2.5 border-t border-zinc-200 bg-zinc-50/70 p-3.5 sm:grid-cols-2 lg:grid-cols-3">
                    {GLOSSARY_ITEMS.map((item) => (
                      <div
                        key={item.term}
                        className="rounded-lg border border-zinc-200 bg-white p-2.5"
                      >
                        <div className="text-[11px] font-bold text-zinc-900">
                          {item.term}
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-zinc-600">
                          {item.desc}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Analyst Findings */}
              <div className="mt-5">
                <div className="mb-2.5 flex items-center gap-1.5 text-xs font-bold tracking-wider text-zinc-700 uppercase">
                  <Sparkles className="h-3.5 w-3.5 text-zinc-900" />
                  Synthèse analytique — Constats clés
                </div>
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {report.findings.map((f) => {
                    const style =
                      f.severity === "positive"
                        ? "border-teal-200 bg-teal-50/60"
                        : f.severity === "warning"
                          ? "border-amber-200 bg-amber-50/60"
                          : f.severity === "insight"
                            ? "border-zinc-300 bg-zinc-50"
                            : "border-zinc-200 bg-white";
                    return (
                      <article
                        key={f.id}
                        className={`rounded-xl border p-3.5 ${style}`}
                      >
                        <div className="flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-zinc-500 uppercase">
                          {f.severity === "warning" ? (
                            <AlertTriangle className="h-3 w-3 text-amber-600" />
                          ) : f.severity === "positive" ? (
                            <CheckCircle2 className="h-3 w-3 text-teal-600" />
                          ) : (
                            <Info className="h-3 w-3 text-zinc-600" />
                          )}
                          <span>{f.category}</span>
                        </div>
                        <h2 className="mt-1 text-xs font-bold text-zinc-950 sm:text-sm">
                          {f.title}
                        </h2>
                        <p className="mt-1 text-xs leading-relaxed text-zinc-600">
                          {f.detail}
                        </p>
                      </article>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* -------------------------------------------------------------- */}
            {/* SECTION 01 — 2D CARTOGRAPHY & PARETO CONCENTRATION             */}
            {/* -------------------------------------------------------------- */}
            <section id="sec-carte" className="report-section space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <span className="font-mono text-[11px] font-bold text-zinc-400">
                    SECTION 01
                  </span>
                  <h2 className="text-lg font-bold tracking-tight text-zinc-950">
                    Où se concentrent les piétons ? (Carte 2D &amp; Pareto)
                  </h2>
                </div>
                <p className="text-xs text-zinc-500">
                  Cliquez sur un point sur la carte 2D ou dans le registre pour voir le détail de la rue
                </p>
              </div>

              <TakeawayStrip text={report.brief.takeaways.spatial} />

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div data-onboarding="report-map" className="lg:col-span-7">
                  <ReportMap2D
                    key={selectedCity}
                    city={selectedCity}
                    scope={report.scope}
                    sensors={report.sensors}
                    selectedSensorId={selectedSensorId}
                    onSelectSensor={setSelectedSensorId}
                  />
                </div>

                <div className="flex flex-col gap-4 lg:col-span-5">
                  <ParetoLorenzChart
                    points={report.distribution.paretoCurve}
                    gini={report.kpis.gini}
                    giniQualification={report.kpis.giniQualification}
                    top20SharePct={report.kpis.top20PctSharePct}
                    top5SharePct={report.kpis.top5SharePct}
                  />

                  {/* Selected Sensor Inspector Card */}
                  <div className="report-card flex-1 rounded-xl border border-zinc-200 bg-white p-4 shadow-xs">
                    {selectedSensor ? (
                      <div>
                        <div className="flex items-start justify-between gap-2 border-b border-zinc-100 pb-2.5">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {selectedSensor.rank !== null && (
                                <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                                  #{selectedSensor.rank}
                                </span>
                              )}
                              <span className="font-mono text-[10.5px] text-zinc-500">
                                {selectedSensor.sensor_name}
                              </span>
                              {(() => {
                                const cat = getSensorCategoryMeta(
                                  selectedSensor.category
                                );
                                return (
                                  <span
                                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${cat.badgeClass}`}
                                  >
                                    {cat.label}
                                  </span>
                                );
                              })()}
                              {selectedSensor.vsMedianRatio !== null && (
                                <span className="rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-teal-800 tabular-nums">
                                  ×{formatDecimalFr(selectedSensor.vsMedianRatio, selectedSensor.vsMedianRatio < 0.1 ? 2 : 1)} vs rue typique
                                </span>
                              )}
                            </div>
                            <h3 className="mt-1 truncate text-sm font-bold text-zinc-950">
                              {selectedSensor.displayName}
                            </h3>
                            {selectedSensor.disambiguator && (
                              <p className="truncate text-[10.5px] text-zinc-500">
                                Tronçon : {selectedSensor.disambiguator}
                              </p>
                            )}
                          </div>
                          <Link
                            href={
                              selectedCity === "melbourne"
                                ? "/analytics"
                                : `/analytics?city=${selectedCity}`
                            }
                            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 px-2 py-1 text-[10.5px] font-semibold text-zinc-700 hover:border-zinc-900 hover:text-zinc-900 print:hidden"
                          >
                            Vue avancée
                            <ArrowUpRight className="h-3 w-3" />
                          </Link>
                        </div>

                        <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                          <div className="rounded-lg bg-zinc-50 p-2">
                            <div className="text-[10px] text-zinc-500 uppercase">
                              Flux moyen
                            </div>
                            <div className="font-mono text-sm font-bold text-zinc-900 tabular-nums">
                              {formatNumber(selectedSensor.avgHourly)}/h ({formatDecimalFr(selectedSensor.shareOfNetworkPct)} %)
                            </div>
                          </div>
                          <div className="rounded-lg bg-zinc-50 p-2">
                            <div className="text-[10px] text-zinc-500 uppercase">
                              Pic &amp; heure de pointe
                            </div>
                            <div className="font-mono text-sm font-bold text-zinc-900 tabular-nums">
                              {selectedSensor.peakHourly !== null
                                ? `${formatNumber(selectedSensor.peakHourly)}/h`
                                : "—"}
                              {selectedSensor.peakHour !== null
                                ? ` · ${String(selectedSensor.peakHour).padStart(2, "0")}h`
                                : ""}
                            </div>
                          </div>
                          <div className="rounded-lg bg-zinc-50 p-2">
                            <div className="text-[10px] text-zinc-500 uppercase">
                              Semaine / Week-end
                            </div>
                            <div className="font-mono text-xs font-semibold text-zinc-800 tabular-nums">
                              {selectedSensor.avgWeekday !== null
                                ? `${formatNumber(selectedSensor.avgWeekday)}/h`
                                : "—"}{" "}
                              ·{" "}
                              {selectedSensor.avgWeekend !== null
                                ? `${formatNumber(selectedSensor.avgWeekend)}/h`
                                : "N/A"}
                            </div>
                          </div>
                          <div className="rounded-lg bg-zinc-50 p-2">
                            <div className="text-[10px] text-zinc-500 uppercase">
                              Record journalier
                            </div>
                            <div className="font-mono text-xs font-semibold text-zinc-800 tabular-nums">
                              {selectedSensor.recordDayTotal !== null
                                ? `${formatNumber(selectedSensor.recordDayTotal)} (${formatDateFr(selectedSensor.recordDayDate)})`
                                : "—"}
                            </div>
                          </div>
                        </div>

                        {selectedSensor.dir1Pct !== null && (
                          <div className="mt-3">
                            <div className="flex justify-between text-[10.5px] font-medium text-zinc-600">
                              <span className="truncate">
                                {translateDirectionLabel(selectedSensor.direction_1) ?? "Dir. 1"} :{" "}
                                {Math.round(selectedSensor.dir1Pct)} %
                              </span>
                              <span className="truncate">
                                {translateDirectionLabel(selectedSensor.direction_2) ?? "Dir. 2"} :{" "}
                                {Math.round(100 - selectedSensor.dir1Pct)} %
                              </span>
                            </div>
                            <div className="mt-1 flex h-2 w-full overflow-hidden rounded-full bg-rose-500">
                              <div
                                className="bg-teal-600"
                                style={{ width: `${selectedSensor.dir1Pct}%` }}
                              />
                            </div>
                          </div>
                        )}

                        {selectedSensor.hourlyProfile24.length === 24 && (
                          <div className="mt-3 border-t border-zinc-100 pt-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
                              <label
                                htmlFor="sensor-compare-select"
                                className="text-[10.5px] font-semibold text-zinc-600"
                              >
                                Comparer le profil 24h avec :
                              </label>
                              <select
                                id="sensor-compare-select"
                                value={compareTarget ? String(compareTarget.location_id) : ""}
                                onChange={(e) =>
                                  setCompareSensorId(
                                    e.target.value ? Number(e.target.value) : null
                                  )
                                }
                                className="h-7 max-w-[210px] rounded-md border border-zinc-300 bg-white px-2 text-[11px] font-medium text-zinc-800 outline-none focus:border-zinc-900"
                              >
                                <option value="">Moyenne de la ville</option>
                                {activeCompareCandidates.map((c) => (
                                  <option key={c.location_id} value={c.location_id}>
                                    #{c.rank} {c.displayName}
                                    {c.disambiguator ? ` (${c.disambiguator})` : ""}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <SensorMiniCompareChart
                              primaryLabel={selectedSensor.displayName}
                              primaryHourly={selectedSensor.hourlyProfile24}
                              baselineLabel={
                                compareTarget
                                  ? compareTarget.displayName
                                  : "Moyenne de la ville"
                              }
                              baselineHourly={
                                compareTarget
                                  ? compareTarget.hourlyProfile24
                                  : report.temporal.hourlyProfile.map((p) => p.avgAll)
                              }
                              isCityBaseline={!compareTarget}
                            />
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex h-full flex-col justify-center text-center text-xs text-zinc-500">
                        <MapPin className="mx-auto mb-1.5 h-5 w-5 text-zinc-400" />
                        Sélectionnez un capteur sur la carte 2D pour afficher sa fiche complète.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* -------------------------------------------------------------- */}
            {/* SECTION 02 — TEMPORAL DYNAMICS & TRAJECTORY                    */}
            {/* -------------------------------------------------------------- */}
            <section id="sec-rythmes" className="report-section space-y-4">
              <div>
                <span className="font-mono text-[11px] font-bold text-zinc-400">
                  SECTION 02
                </span>
                <h2 className="text-lg font-bold tracking-tight text-zinc-950">
                  À quels moments la ville s&apos;anime-t-elle ?
                </h2>
              </div>

              <TakeawayStrip text={report.brief.takeaways.temporal} />

              <CityDiurnalBandChart
                hourlyProfile={report.temporal.hourlyProfile}
                hasWeekendData={report.scope.hasWeekendData}
                peakHour={report.kpis.peakHour}
              />

              <TimeBandBreakdownBar bands={report.temporal.timeBands} />

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-xs">
                  <WeeklyHeatmapChart heatmap={report.temporal.heatmap7x24} />
                </div>
                <DowProfileChart dow={report.temporal.dayOfWeekProfile} />
              </div>

              {report.scope.hasLongitudinalHistory ? (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                  <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-5">
                    <NetworkTrendChart
                      history={report.temporal.networkHistory}
                      indexBaseYear={report.kpis.indexBaseYear}
                    />
                  </div>
                  <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-4">
                    <SeasonalityChart
                      seasonality={report.temporal.monthlySeasonality}
                      hemisphere={report.scope.hemisphere}
                    />
                  </div>
                  <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-3">
                    <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
                      Paliers structurels
                    </h3>
                    <div className="mt-2.5 space-y-2">
                      {report.temporal.periodComparison.map((st) => (
                        <div
                          key={st.id}
                          className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-2.5"
                        >
                          <div className="flex items-baseline justify-between">
                            <span className="text-xs font-bold text-zinc-900">
                              {st.label}
                            </span>
                            <span className="font-mono text-[10px] text-zinc-500">
                              {st.yearsLabel}
                            </span>
                          </div>
                          <div className="mt-1 flex items-baseline justify-between font-mono text-xs tabular-nums">
                            <span className="font-semibold text-zinc-800">
                              {formatNumber(st.avgHourly)}/h
                            </span>
                            {st.indexAvg !== null && (
                              <span className="text-teal-700">
                                Indice {st.indexAvg.toFixed(1)}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                    <p className="mt-2.5 text-[10.5px] leading-snug text-zinc-500">
                      La moyenne brute baisse plus vite car de nouveaux capteurs ont été posés dans des rues plus calmes ; l&apos;indice compare uniquement les mêmes rues qu&apos;en 2019.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                  <div className="lg:col-span-8">
                    <RecentDailyChart days={report.temporal.recentDailySeries} />
                  </div>
                  <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 lg:col-span-4">
                    <div className="text-[10px] font-bold tracking-wider text-amber-800 uppercase">
                      Portée temporelle ({report.scope.distinctCalendarDays} jours)
                    </div>
                    <h3 className="mt-1 text-sm font-bold text-amber-950">
                      Pas d&apos;extrapolation annuelle ou saisonnière
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-amber-900">
                      La base locale contient {report.scope.distinctCalendarDays} jours
                      calendaires pour {report.scope.cityName} (du{" "}
                      {formatDateFr(report.scope.firstDate)} au{" "}
                      {formatDateFr(report.scope.lastDate)}). Pour garantir une
                      analyse rigoureuse, les courbes pluriannuelles et saisonnières ne
                      sont affichées qu&apos;à partir d&apos;un historique annuel complet.
                    </p>
                  </div>
                </div>
              )}
            </section>

            {/* -------------------------------------------------------------- */}
            {/* SECTION 03 — DISTRIBUTION, SEGMENTATION & TOP ARTERIES         */}
            {/* -------------------------------------------------------------- */}
            <section id="sec-distribution" className="report-section space-y-4">
              <div>
                <span className="font-mono text-[11px] font-bold text-zinc-400">
                  SECTION 03
                </span>
                <h2 className="text-lg font-bold tracking-tight text-zinc-950">
                  Toutes les rues se ressemblent-elles ?
                </h2>
              </div>

              <TakeawayStrip text={report.brief.takeaways.distribution} />

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="lg:col-span-6">
                  <DistributionHistogramChart
                    bins={report.distribution.histogram}
                    quantiles={report.distribution.quantiles}
                  />
                </div>

                <div className="flex flex-col justify-between gap-4 rounded-xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-6">
                  <div>
                    <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
                      Niveaux de fréquentation des rues (piétons/h)
                    </h3>
                    <div className="mt-2.5 grid grid-cols-4 gap-2 font-mono text-xs tabular-nums">
                      {[
                        { label: "Min", v: report.distribution.quantiles.min },
                        { label: "P10", v: report.distribution.quantiles.p10 },
                        { label: "P25", v: report.distribution.quantiles.p25 },
                        { label: "Médiane", v: report.distribution.quantiles.median },
                        { label: "Moyenne", v: report.distribution.quantiles.mean },
                        { label: "P75", v: report.distribution.quantiles.p75 },
                        { label: "P90", v: report.distribution.quantiles.p90 },
                        { label: "Max", v: report.distribution.quantiles.max },
                      ].map((q) => (
                        <div
                          key={q.label}
                          className="rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5"
                        >
                          <div className="text-[9.5px] text-zinc-500 uppercase">
                            {q.label}
                          </div>
                          <div className="font-bold text-zinc-900">
                            {formatNumber(q.v)}
                          </div>
                        </div>
                      ))}
                    </div>

                    {report.distribution.archetypes.length > 0 && (
                      <div className="mt-3 border-t border-zinc-100 pt-3">
                        <div className="text-[10.5px] font-bold tracking-wide text-zinc-600 uppercase">
                          Exemples concrets sur la carte
                        </div>
                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                          {report.distribution.archetypes.map((a) => (
                            <button
                              key={a.role}
                              type="button"
                              onClick={() => {
                                setSelectedSensorId(a.location_id);
                                scrollToSection("sec-carte");
                              }}
                              className="cursor-pointer rounded-lg border border-zinc-200 bg-zinc-50/70 p-2 text-left transition hover:border-zinc-900 hover:bg-white"
                            >
                              <div className="text-[9.5px] font-bold text-zinc-500 uppercase">
                                {a.label}
                              </div>
                              <div className="mt-0.5 truncate text-[11px] font-semibold text-zinc-900">
                                {a.sensor_description}
                              </div>
                              <div className="mt-0.5 font-mono text-[10.5px] font-bold text-zinc-700 tabular-nums">
                                {formatNumber(a.avgHourly)}/h{" "}
                                <span className="font-normal text-zinc-400">
                                  · {a.quantileLabel}
                                </span>
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div>
                    <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
                      {report.distribution.segmentationBasis === "usage"
                        ? "Types de quartiers (Semaine vs Week-end)"
                        : report.distribution.segmentationBasis === "volume_tier"
                          ? "Répartition par niveau de fréquentation"
                          : "Répartition par créneau horaire dominant"}
                    </h3>
                    <div className="mt-2 space-y-2">
                      {report.distribution.segments.map((seg) => (
                        <div key={seg.id} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-800">
                              <span
                                className="h-2.5 w-2.5 rounded-full"
                                style={{ backgroundColor: seg.color }}
                              />
                              {seg.label}
                            </span>
                            <span className="font-mono text-[11px] text-zinc-600 tabular-nums">
                              {seg.sensorCount} capt. ({seg.sensorSharePct}%) ·{" "}
                              <strong>{seg.volumeSharePct}% du flux</strong>
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-100">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${seg.volumeSharePct}%`,
                                backgroundColor: seg.color,
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Top 10 Arteries + Directional Balance */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-7">
                  <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
                    Top 10 des artères les plus fréquentées
                  </h3>
                  <div className="mt-3 space-y-2">
                    {top10Sensors.map((s) => (
                      <button
                        key={s.location_id}
                        type="button"
                        onClick={() => {
                          setSelectedSensorId(s.location_id);
                          scrollToSection("sec-carte");
                        }}
                        className="group flex w-full cursor-pointer items-center gap-2.5 text-left"
                      >
                        <span className="w-6 shrink-0 font-mono text-[11px] font-bold text-zinc-400 tabular-nums">
                          #{s.rank}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span className="truncate font-semibold text-zinc-900 group-hover:underline">
                              {s.displayName}
                              {s.disambiguator && (
                                <span className="ml-1.5 font-normal text-zinc-500">
                                  ({s.disambiguator})
                                </span>
                              )}
                            </span>
                            <span className="shrink-0 font-mono text-[11px] font-bold text-zinc-800 tabular-nums">
                              {formatNumber(s.avgHourly)}/h ({formatDecimalFr(s.shareOfNetworkPct)} %)
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
                            <div
                              className="h-full rounded-full bg-zinc-900 transition-colors group-hover:bg-red-700"
                              style={{
                                width: `${(s.avgHourly / maxSensorAvg) * 100}%`,
                              }}
                            />
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="report-card rounded-xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-5">
                  <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
                    Équilibre directionnel sur les axes majeurs
                  </h3>
                  {directionalTop6.length > 0 ? (
                    <div className="mt-3 space-y-3">
                      {directionalTop6.map((s) => (
                        <div key={s.location_id} className="space-y-1">
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span className="truncate font-semibold text-zinc-900">
                              {s.displayName}
                              {s.disambiguator && (
                                <span className="ml-1 text-[10.5px] font-normal text-zinc-500">
                                  ({s.disambiguator})
                                </span>
                              )}
                            </span>
                            <span className="shrink-0 font-mono text-[10.5px] text-zinc-600 tabular-nums">
                              {Math.round(s.dir1Pct ?? 50)} % /{" "}
                              {Math.round(100 - (s.dir1Pct ?? 50))} %
                            </span>
                          </div>
                          <div className="flex h-2 w-full overflow-hidden rounded-full bg-rose-500">
                            <div
                              className="bg-teal-600"
                              style={{ width: `${s.dir1Pct ?? 50}%` }}
                            />
                          </div>
                          <div className="flex justify-between gap-2 text-[10px] text-zinc-500">
                            <span className="truncate">
                              {translateDirectionLabel(s.direction_1) ?? "Dir. 1"}
                            </span>
                            <span className="truncate">
                              {translateDirectionLabel(s.direction_2) ?? "Dir. 2"}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-4 text-xs text-zinc-500">
                      Aucune ventilation bidirectionnelle disponible sur ce réseau.
                    </p>
                  )}
                </div>
              </div>

              {report.scope.hasBaseline2019 &&
                (report.distribution.topGainers2019.length > 0 ||
                  report.distribution.topDecliners2019.length > 0) && (
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div className="rounded-xl border border-teal-200 bg-teal-50/40 p-4 shadow-xs">
                      <div className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-teal-900 uppercase">
                        <TrendingUp className="h-3.5 w-3.5 text-teal-700" />
                        Plus fortes hausses vs 2019 (à capteurs identiques)
                      </div>
                      <div className="mt-2.5 space-y-2">
                        {report.distribution.topGainers2019.map((m) => (
                          <button
                            key={m.location_id}
                            type="button"
                            onClick={() => {
                              setSelectedSensorId(m.location_id);
                              scrollToSection("sec-carte");
                            }}
                            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-teal-200/80 bg-white px-3 py-2 text-left text-xs transition hover:border-teal-600"
                          >
                            <span className="truncate font-semibold text-zinc-900">
                              {m.sensor_description}
                            </span>
                            <span className="shrink-0 font-mono text-xs font-bold text-teal-700 tabular-nums">
                              {formatSignedPct(m.recoveryPct)} · {formatNumber(m.avgHourly)}/h
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-xl border border-orange-200 bg-orange-50/40 p-4 shadow-xs">
                      <div className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-orange-900 uppercase">
                        <TrendingDown className="h-3.5 w-3.5 text-orange-700" />
                        Plus forts replis vs 2019 (à capteurs identiques)
                      </div>
                      <div className="mt-2.5 space-y-2">
                        {report.distribution.topDecliners2019.map((m) => (
                          <button
                            key={m.location_id}
                            type="button"
                            onClick={() => {
                              setSelectedSensorId(m.location_id);
                              scrollToSection("sec-carte");
                            }}
                            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-orange-200/80 bg-white px-3 py-2 text-left text-xs transition hover:border-orange-600"
                          >
                            <span className="truncate font-semibold text-zinc-900">
                              {m.sensor_description}
                            </span>
                            <span className="shrink-0 font-mono text-xs font-bold text-orange-700 tabular-nums">
                              {formatSignedPct(m.recoveryPct)} · {formatNumber(m.avgHourly)}/h
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
            </section>

            {/* -------------------------------------------------------------- */}
            {/* SECTION 04 — FULL SENSOR REGISTRY TABLE                        */}
            {/* -------------------------------------------------------------- */}
            <section
              id="sec-registre"
              className="report-section rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs sm:p-5"
            >
              <div data-onboarding="report-registry" className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="font-mono text-[11px] font-bold text-zinc-400">
                    SECTION 04
                  </span>
                  <h2 className="text-lg font-bold tracking-tight text-zinc-950">
                    Explorer chaque rue capteur par capteur ({filteredSensors.length}/
                    {report.sensors.length})
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2 print:hidden">
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filtrer rue, code, ID…"
                      className="h-8 w-48 rounded-lg border border-zinc-300 bg-white pr-2.5 pl-8 text-xs text-zinc-900 outline-none focus:border-zinc-900"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 text-[11px] font-semibold">
                    {(
                      [
                        { id: "all", label: "Tous" },
                        { id: "active", label: "Actifs" },
                        { id: "top20", label: "Top 20 %" },
                        ...(report.scope.hasWeekendData
                          ? [
                              { id: "office" as const, label: "Bureaux" },
                              { id: "leisure" as const, label: "Loisirs" },
                            ]
                          : []),
                        { id: "silent", label: "Silencieux" },
                      ] as Array<{ id: FilterPreset; label: string }>
                    ).map((pill) => (
                      <button
                        key={pill.id}
                        type="button"
                        onClick={() => setFilterPreset(pill.id)}
                        className={`cursor-pointer rounded-md px-2 py-1 transition ${
                          filterPreset === pill.id
                            ? "bg-zinc-900 text-white"
                            : "text-zinc-600 hover:text-zinc-900"
                        }`}
                      >
                        {pill.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="mt-3 max-h-[460px] overflow-auto rounded-xl border border-zinc-200 print:max-h-none">
                <table className="w-full min-w-[780px] text-left text-xs">
                  <thead className="sticky top-0 z-10 border-b border-zinc-200 bg-zinc-50 text-[10.5px] font-bold tracking-wide text-zinc-600 uppercase">
                    <tr>
                      {(
                        [
                          { key: "rank" as const, label: "Rang", align: "left" as const, title: "Classement par fréquentation horaire" },
                          { key: "name" as const, label: "Capteur / Artère", align: "left" as const, title: "Nom et identifiant du capteur" },
                          { key: "avgHourly" as const, label: "Moy./h", align: "right" as const, title: "Passages moyens par heure sur la période" },
                          { key: "shareOfNetworkPct" as const, label: "Part", align: "right" as const, title: "Part de ce capteur dans le trafic total mesuré" },
                          { key: "avgWeekday" as const, label: "Sem.", align: "right" as const, title: "Moyenne horaire du lundi au vendredi" },
                          ...(showWeekendCol
                            ? [
                                {
                                  key: "avgWeekend" as const,
                                  label: "WE",
                                  align: "right" as const,
                                  title: "Moyenne horaire samedi et dimanche",
                                },
                              ]
                            : []),
                          ...(showRecoveryCol
                            ? [
                                {
                                  key: "recoveryPct" as const,
                                  label: "vs 2019",
                                  align: "right" as const,
                                  title: "Évolution par rapport aux mêmes mois de 2019",
                                },
                              ]
                            : []),
                          { key: "validDays" as const, label: "J. valides", align: "right" as const, title: "Nombre de journées complètes (≥ 20 h publiées)" },
                          { key: "peakHourly" as const, label: "Pic/h", align: "right" as const, title: "Maximum horaire historique enregistré" },
                        ]
                      ).map((col) => (
                        <th
                          key={col.key}
                          title={col.title}
                          className={`px-3 py-2 ${
                            col.align === "right" ? "text-right" : "text-left"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleSort(col.key)}
                            className="inline-flex cursor-pointer items-center gap-1 hover:text-zinc-950"
                          >
                            <span>{col.label}</span>
                            <ArrowDownUp className="h-3 w-3 opacity-50" />
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 font-mono text-[11.5px] tabular-nums">
                    {filteredSensors.map((s) => {
                      const isSel = s.location_id === selectedSensorId;
                      return (
                        <tr
                          key={s.location_id}
                          onClick={() => {
                            setSelectedSensorId(s.location_id);
                            scrollToSection("sec-carte");
                          }}
                          className={`cursor-pointer transition ${
                            isSel
                              ? "bg-amber-50/90"
                              : "hover:bg-zinc-50"
                          }`}
                        >
                          <td className="px-3 py-2 font-bold text-zinc-700">
                            {s.rank !== null ? `#${s.rank}` : "—"}
                          </td>
                          <td className="max-w-[260px] px-3 py-2 font-sans">
                            <div className="truncate font-semibold text-zinc-900">
                              {s.displayName}
                            </div>
                            <div className="truncate font-mono text-[10px] text-zinc-500">
                              {s.disambiguator ? `${s.disambiguator} · ` : ""}
                              {s.sensor_name} · #{s.location_id}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right font-bold text-zinc-900">
                            {s.avgHourly > 0 ? formatNumber(s.avgHourly) : "0"}
                          </td>
                          <td className="px-3 py-2 text-right text-zinc-600">
                            {s.shareOfNetworkPct > 0
                              ? `${s.shareOfNetworkPct.toFixed(1)}%`
                              : "—"}
                          </td>
                          <td className="px-3 py-2 text-right text-blue-700">
                            {s.avgWeekday !== null
                              ? formatNumber(s.avgWeekday)
                              : "—"}
                          </td>
                          {showWeekendCol && (
                            <td className="px-3 py-2 text-right text-violet-700">
                              {s.avgWeekend !== null
                                ? formatNumber(s.avgWeekend)
                                : "—"}
                            </td>
                          )}
                          {showRecoveryCol && (
                            <td
                              className={`px-3 py-2 text-right font-semibold ${
                                s.recoveryPct === null
                                  ? "text-zinc-400"
                                  : s.recoveryPct >= 0
                                    ? "text-teal-700"
                                    : "text-orange-600"
                              }`}
                            >
                              {formatSignedPct(s.recoveryPct)}
                            </td>
                          )}
                          <td className="px-3 py-2 text-right text-zinc-600">
                            {formatNumber(s.validDays)}
                          </td>
                          <td className="px-3 py-2 text-right text-zinc-600">
                            {s.peakHourly !== null
                              ? formatNumber(s.peakHourly)
                              : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* -------------------------------------------------------------- */}
            {/* SECTION 05 — CROSS-CITY BENCHMARK                              */}
            {/* -------------------------------------------------------------- */}
            <section id="sec-benchmark" className="report-section space-y-4">
              <div>
                <span className="font-mono text-[11px] font-bold text-zinc-400">
                  SECTION 05
                </span>
                <h2 className="text-lg font-bold tracking-tight text-zinc-950">
                  Comment la ville se situe-t-elle face aux autres ?
                </h2>
              </div>

              <TakeawayStrip text={report.brief.takeaways.benchmark} />

              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs leading-relaxed text-amber-950">
                <strong className="inline-flex items-center gap-1.5 font-bold">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-700" />
                  Attention aux comparaisons directes :
                </strong>{" "}
                ces villes n&apos;ont ni le même maillage de capteurs (29 artères centrales à Toulouse vs parcs et axes périphériques inclus à Lyon), ni les mêmes dates d&apos;observation (fin décembre à Toulouse vs 18 ans à Melbourne). Cliquez sur une ligne pour ouvrir son rapport complet.
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white shadow-xs lg:col-span-8">
                  <table className="w-full min-w-[640px] text-left text-xs">
                    <thead className="border-b border-zinc-200 bg-zinc-50 text-[10.5px] font-bold tracking-wide text-zinc-600 uppercase">
                      <tr>
                        <th className="px-3 py-2.5">Ville</th>
                        <th className="px-3 py-2.5 text-right">Actifs / Parc</th>
                        <th className="px-3 py-2.5 text-right">Moy./h</th>
                        <th className="px-3 py-2.5 text-right">Médiane/h</th>
                        <th className="px-3 py-2.5 text-right">Pic/h</th>
                        <th className="px-3 py-2.5 text-right">Top 20 %</th>
                        <th className="px-3 py-2.5 text-right">Gini</th>
                        <th className="px-3 py-2.5">Fenêtre &amp; Portée</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 font-mono text-[11.5px] tabular-nums">
                      {report.crossCityBenchmark.map((row) => {
                        const isCur = row.cityId === selectedCity;
                        return (
                          <tr
                            key={row.cityId}
                            onClick={() => handleCityChange(row.cityId)}
                            className={`cursor-pointer transition ${
                              isCur ? "bg-zinc-900/5 font-semibold" : "hover:bg-zinc-50"
                            }`}
                          >
                            <td className="px-3 py-2.5 font-sans font-bold text-zinc-950">
                              {row.name}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              {row.activeSensors}/{row.installedSensors} ({row.activeRatePct}%)
                            </td>
                            <td className="px-3 py-2.5 text-right font-bold text-zinc-900">
                              {formatNumber(row.avgHourly)}
                            </td>
                            <td className="px-3 py-2.5 text-right text-teal-700">
                              {formatNumber(row.medianHourly)}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              {formatNumber(row.peakHourly)}
                            </td>
                            <td className="px-3 py-2.5 text-right text-red-700">
                              {row.top20SharePct.toFixed(1)}%
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              {row.gini.toFixed(2)}
                            </td>
                            <td className="px-3 py-2.5 font-sans text-[11px] text-zinc-600">
                              {row.comparabilityNote}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="lg:col-span-4">
                  <CrossCityComparisonChart
                    rows={report.crossCityBenchmark}
                    activeCity={selectedCity}
                  />
                </div>
              </div>
            </section>

            {/* -------------------------------------------------------------- */}
            {/* SECTION 06 — DATA QUALITY AUDIT & METHODOLOGY                  */}
            {/* -------------------------------------------------------------- */}
            <section
              id="sec-qualite"
              className="report-section rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs"
            >
              <div>
                <span className="font-mono text-[11px] font-bold text-zinc-400">
                  SECTION 06
                </span>
                <h2 className="text-lg font-bold tracking-tight text-zinc-950">
                  Pistes d&apos;action, fiabilité &amp; méthode de calcul
                </h2>
              </div>

              {/* Transparent 4-Pillar Data Confidence Meter */}
              <div data-onboarding="report-quality" className="report-card mt-4 rounded-xl border border-zinc-200 bg-zinc-50/70 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-zinc-800" />
                    <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
                      Indice de confiance des données
                    </h3>
                  </div>
                  <span
                    className={`rounded-md border px-2 py-0.5 font-mono text-xs font-bold tabular-nums ${
                      report.dataQuality.confidence.level === "high"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : report.dataQuality.confidence.level === "medium"
                          ? "border-amber-200 bg-amber-50 text-amber-800"
                          : "border-orange-200 bg-orange-50 text-orange-800"
                    }`}
                  >
                    {report.dataQuality.confidence.label} · {report.dataQuality.confidence.score}/100
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-zinc-600">
                  {report.dataQuality.confidence.summary}
                </p>
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {report.dataQuality.confidence.criteria.map((c) => {
                    const pct = Math.round((c.score / Math.max(1, c.max)) * 100);
                    return (
                      <div
                        key={c.id}
                        className="rounded-lg border border-zinc-200 bg-white p-2.5"
                      >
                        <div className="flex items-baseline justify-between gap-1 text-[11px]">
                          <span className="font-semibold text-zinc-800">
                            {c.label}
                          </span>
                          <span className="font-mono font-bold text-zinc-900 tabular-nums">
                            {c.score}/{c.max}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
                          <div
                            className={`h-full rounded-full ${
                              pct >= 75
                                ? "bg-teal-600"
                                : pct >= 45
                                  ? "bg-amber-500"
                                  : "bg-orange-600"
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <div className="mt-1 text-[10px] text-zinc-500">
                          {c.detail}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Actionable Recommendations */}
              {report.recommendations.length > 0 && (
                <div className="report-card mt-4 rounded-xl border border-zinc-200 bg-zinc-50/70 p-4">
                  <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
                    Pistes d&apos;analyse &amp; points d&apos;attention opérationnels
                  </h3>
                  <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2">
                    {report.recommendations.map((rec) => {
                      const badgeStyle =
                        rec.priority === "high"
                          ? "border-amber-200 bg-amber-100 text-amber-900"
                          : rec.priority === "medium"
                            ? "border-sky-200 bg-sky-100 text-sky-900"
                            : "border-teal-200 bg-teal-100 text-teal-900";
                      const badgeLabel =
                        rec.priority === "high"
                          ? "Prioritaire"
                          : rec.priority === "medium"
                            ? "À surveiller"
                            : "Opportunité";
                      return (
                        <div
                          key={rec.id}
                          className="rounded-xl border border-zinc-200 bg-white p-3.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-bold tracking-wider text-zinc-500 uppercase">
                              {rec.theme}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${badgeStyle}`}
                            >
                              {badgeLabel}
                            </span>
                          </div>
                          <div className="mt-1 text-xs font-bold text-zinc-950">
                            {rec.title}
                          </div>
                          <p className="mt-1 text-xs leading-relaxed text-zinc-600">
                            {rec.detail}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3">
                  <div className="text-[10px] font-bold text-zinc-500 uppercase">
                    Jours complets
                  </div>
                  <div className="mt-1 font-mono text-lg font-bold text-zinc-900 tabular-nums">
                    {report.dataQuality.validDayRatePct}%
                  </div>
                  <div className="text-[10.5px] text-zinc-500 tabular-nums">
                    {formatNumber(report.dataQuality.validSensorDays)} valides /{" "}
                    {formatNumber(report.dataQuality.invalidSensorDays)} exclues
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3">
                  <div className="text-[10px] font-bold text-zinc-500 uppercase">
                    Jours 20–23h corrigés
                  </div>
                  <div className="mt-1 font-mono text-lg font-bold text-zinc-900 tabular-nums">
                    {report.dataQuality.partialValidRatePct}%
                  </div>
                  <div className="text-[10.5px] text-zinc-500 tabular-nums">
                    {formatNumber(report.dataQuality.partialValidDays20to23h)} jours
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3">
                  <div className="text-[10px] font-bold text-zinc-500 uppercase">
                    Capteurs actifs
                  </div>
                  <div className="mt-1 font-mono text-lg font-bold text-zinc-900 tabular-nums">
                    {report.dataQuality.activeSensorRatePct}%
                  </div>
                  <div className="text-[10.5px] text-zinc-500 tabular-nums">
                    {report.dataQuality.silentSensors.length} silencieux
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3">
                  <div className="text-[10px] font-bold text-zinc-500 uppercase">
                    Capteurs double sens
                  </div>
                  <div className="mt-1 font-mono text-lg font-bold text-zinc-900 tabular-nums">
                    {report.dataQuality.directionalSensorRatePct}%
                  </div>
                  <div className="text-[10.5px] text-zinc-500 tabular-nums">
                    {report.scope.directionalSensors}/{report.scope.installedSensors} capteurs
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3">
                  <div className="text-[10px] font-bold text-zinc-500 uppercase">
                    Dernière mise à jour
                  </div>
                  <div className="mt-1 font-mono text-sm font-bold text-zinc-900">
                    {report.dataQuality.lastEtlStatus === "SUCCESS"
                      ? "Import réussi"
                      : report.dataQuality.lastEtlStatus ?? "Base complète"}
                  </div>
                  <div className="truncate text-[10.5px] text-zinc-500">
                    {report.dataQuality.lastEtlAt ?? "Historique chargé"}
                  </div>
                </div>
              </div>

              {report.dataQuality.silentSensors.length > 0 && (
                <div className="mt-4 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3">
                  <button
                    type="button"
                    onClick={() => setShowSilentList((v) => !v)}
                    className="flex w-full cursor-pointer items-center justify-between text-xs font-semibold text-zinc-800"
                  >
                    <span>
                      Capteurs sans journée complète exploitable ({report.dataQuality.silentSensors.length})
                    </span>
                    {showSilentList ? (
                      <ChevronUp className="h-4 w-4" />
                    ) : (
                      <ChevronDown className="h-4 w-4" />
                    )}
                  </button>
                  {showSilentList && (
                    <div className="mt-2.5 grid max-h-48 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                      {report.dataQuality.silentSensors.map((s) => (
                        <div
                          key={s.location_id}
                          className="rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="truncate font-semibold text-zinc-800">
                            {s.sensor_description}
                          </div>
                          <div className="font-mono text-[10px] text-zinc-500">
                            {s.sensor_name} · #{s.location_id} ({s.status})
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="mt-4 border-t border-zinc-200 pt-4">
                <h3 className="text-xs font-bold tracking-wide text-zinc-700 uppercase">
                  Règles méthodologiques appliquées
                </h3>
                <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-zinc-600">
                  {report.methodology.map((line, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="font-mono font-bold text-zinc-400">
                        0{i + 1}.
                      </span>
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          </>
        ) : null}
      </main>
    </div>
  );
}
