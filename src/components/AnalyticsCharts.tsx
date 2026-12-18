"use client";

import { useId, useMemo, useState } from "react";
import { Table2 } from "lucide-react";
import type {
  HeatmapCell,
  MonthlySeasonalityPoint,
  NetworkYearPoint,
  SensorHourlyDirectionPoint,
  SensorYearlyPoint,
} from "@/types/analytics";
import type { HourlyProfilePoint } from "@/types/pedestrian";

const DAY_LABELS = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
const MONTH_SHORT_FR = [
  "Jan",
  "Fév",
  "Mar",
  "Avr",
  "Mai",
  "Jun",
  "Jul",
  "Aoû",
  "Sep",
  "Oct",
  "Nov",
  "Déc",
];

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString("fr-FR");
}

function formatCompact(n: number): string {
  if (n >= 1000) {
    const k = n / 1000;
    return `${k >= 10 ? Math.round(k) : k.toFixed(1).replace(".0", "")}k`;
  }
  return String(Math.round(n));
}

function formatHour(h: number): string {
  return `${String(h).padStart(2, "0")}:00`;
}

function niceCeil(val: number): number {
  if (val <= 0) return 10;
  const mag = Math.pow(10, Math.floor(Math.log10(val)));
  const norm = val / mag;
  if (norm <= 1.2) return 1.2 * mag;
  if (norm <= 1.5) return 1.5 * mag;
  if (norm <= 2) return 2 * mag;
  if (norm <= 3) return 3 * mag;
  if (norm <= 5) return 5 * mag;
  if (norm <= 8) return 8 * mag;
  return 10 * mag;
}

function buildSmoothSvgPath(pts: Array<[number, number]>): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

function heatmapWarmColor(ratio: number): string {
  const r = Math.max(0, Math.min(1, ratio));
  if (r <= 0.015) return "#faf8f5";
  const stops: Array<[number, [number, number, number]]> = [
    [0.015, [254, 243, 199]], // #fef3c7 soft cream amber
    [0.22, [252, 211, 77]], // #fcd34d warm amber
    [0.45, [249, 115, 22]], // #f97316 bright orange
    [0.72, [220, 38, 38]], // #dc2626 vermilion
    [1.0, [109, 16, 26]], // #6d101a deep burgundy
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [p0, c0] = stops[i];
    const [p1, c1] = stops[i + 1];
    if (r <= p1) {
      const t = (r - p0) / Math.max(1e-4, p1 - p0);
      const R = Math.round(c0[0] + (c1[0] - c0[0]) * t);
      const G = Math.round(c0[1] + (c1[1] - c0[1]) * t);
      const B = Math.round(c0[2] + (c1[2] - c0[2]) * t);
      return `rgb(${R}, ${G}, ${B})`;
    }
  }
  return "#6d101a";
}

/* -------------------------------------------------------------------------- */
/* 1. NetworkTrendChart                                                       */
/* -------------------------------------------------------------------------- */

interface NetworkTrendChartProps {
  history: NetworkYearPoint[];
  indexBaseYear: number | null;
  selectedYear?: number | null;
  isTimelineMode?: boolean;
  onSelectYear?: (year: number) => void;
}

export function NetworkTrendChart({
  history,
  indexBaseYear,
  selectedYear,
  isTimelineMode = false,
  onSelectYear,
}: NetworkTrendChartProps) {
  const gradId = useId();
  const hasAnyIndex = useMemo(
    () => history.some((h) => h.index !== null),
    [history]
  );
  const [metricMode, setMetricMode] = useState<"index" | "raw">("index");
  const [showTable, setShowTable] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const effectiveMode = metricMode === "index" && hasAnyIndex ? "index" : "raw";

  const chartCalc = useMemo(() => {
    const W = 340;
    const H = 152;
    const padL = 32;
    const padR = 8;
    const padT = 10;
    const plotH = 88;
    const sensorBarTop = padT + plotH + 14;
    const sensorBarH = 18;
    const plotW = W - padL - padR;

    if (history.length === 0) {
      return null;
    }

    const values = history.map((h) =>
      effectiveMode === "index" ? (h.index ?? 0) : h.avgPerSensor
    );
    const validVals =
      effectiveMode === "index"
        ? history.filter((h) => h.index !== null).map((h) => h.index as number)
        : values;
    const rawMax = Math.max(effectiveMode === "index" ? 115 : 10, ...validVals);
    const yMax =
      effectiveMode === "index" ? Math.ceil(rawMax / 20) * 20 : niceCeil(rawMax);
    const maxSensors = Math.max(1, ...history.map((h) => h.activeSensors));

    const xAt = (i: number) =>
      history.length === 1
        ? padL + plotW / 2
        : padL + (i / (history.length - 1)) * plotW;
    const yAt = (v: number) =>
      padT + plotH - (Math.max(0, v) / Math.max(1, yMax)) * plotH;

    const linePts: Array<[number, number]> = [];
    const pointMeta: Array<{
      x: number;
      y: number;
      val: number | null;
      pt: NetworkYearPoint;
    }> = [];

    for (let i = 0; i < history.length; i++) {
      const pt = history[i];
      const val = effectiveMode === "index" ? pt.index : pt.avgPerSensor;
      const x = xAt(i);
      const y = val !== null ? yAt(val) : padT + plotH;
      if (val !== null) linePts.push([x, y]);
      pointMeta.push({ x, y, val, pt });
    }

    const linePath = buildSmoothSvgPath(linePts);
    const areaPath =
      linePts.length > 1
        ? `${linePath} L ${linePts[linePts.length - 1][0].toFixed(1)} ${(padT + plotH).toFixed(1)} L ${linePts[0][0].toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
        : "";

    const covidStartIdx = history.findIndex((h) => h.year === 2020);
    const covidEndIdx = history.findIndex((h) => h.year === 2021);

    return {
      W,
      H,
      padL,
      padR,
      padT,
      plotH,
      plotW,
      sensorBarTop,
      sensorBarH,
      yMax,
      maxSensors,
      linePath,
      areaPath,
      pointMeta,
      covidStartIdx,
      covidEndIdx,
    };
  }, [history, effectiveMode]);

  const hovered = hoveredIdx !== null ? history[hoveredIdx] ?? null : null;

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
          Tendance réseau
        </span>
        <div className="flex items-center gap-1">
          {hasAnyIndex && (
            <div className="inline-flex rounded-md border border-zinc-200 bg-zinc-100 p-0.5 text-[10px] font-semibold">
              <button
                type="button"
                onClick={() => setMetricMode("index")}
                className={`cursor-pointer rounded px-1.5 py-0.5 transition ${
                  effectiveMode === "index"
                    ? "bg-zinc-900 text-white"
                    : "text-zinc-600 hover:text-zinc-900"
                }`}
              >
                Indice 100
              </button>
              <button
                type="button"
                onClick={() => setMetricMode("raw")}
                className={`cursor-pointer rounded px-1.5 py-0.5 transition ${
                  effectiveMode === "raw"
                    ? "bg-zinc-900 text-white"
                    : "text-zinc-600 hover:text-zinc-900"
                }`}
              >
                Moy. brute
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            title={showTable ? "Voir le graphique" : "Voir le tableau"}
            aria-pressed={showTable}
            className={`inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border text-zinc-600 transition ${
              showTable
                ? "border-zinc-900 bg-zinc-900 text-white"
                : "border-zinc-200 bg-white hover:border-zinc-400"
            }`}
          >
            <Table2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Interactive readout */}
      <div className="mt-1 flex items-center justify-between font-mono text-[10px] tabular-nums text-zinc-600">
        {hovered ? (
          <>
            <span className="font-semibold text-zinc-900">
              {hovered.year} ·{" "}
              {hovered.index !== null
                ? `Indice ${hovered.index.toFixed(1)}`
                : `${formatNumber(hovered.avgPerSensor)}/h`}
            </span>
            <span>
              {formatNumber(hovered.avgPerSensor)}/h · {hovered.activeSensors} capt.
            </span>
          </>
        ) : (
          <>
            <span>
              {effectiveMode === "index" && indexBaseYear
                ? `Panel constant (base 100 = ${indexBaseYear})`
                : "Moyenne horaire brute / capteur"}
            </span>
            <span>{history.length} ans</span>
          </>
        )}
      </div>

      {showTable ? (
        <div className="mt-1.5 max-h-44 overflow-y-auto rounded-lg border border-zinc-200 bg-white">
          <table className="w-full text-left font-mono text-[10px] tabular-nums">
            <thead className="sticky top-0 bg-zinc-50 text-zinc-500">
              <tr>
                <th className="px-2 py-1">Année</th>
                <th className="px-2 py-1 text-right">Indice</th>
                <th className="px-2 py-1 text-right">Moy/h</th>
                <th className="px-2 py-1 text-right">Capt.</th>
              </tr>
            </thead>
            <tbody>
              {history.map((pt) => (
                <tr
                  key={pt.year}
                  onClick={() => onSelectYear?.(pt.year)}
                  className="cursor-pointer border-t border-zinc-100 hover:bg-zinc-50"
                >
                  <td className="px-2 py-1 font-semibold text-zinc-900">
                    {pt.year}
                  </td>
                  <td className="px-2 py-1 text-right text-teal-700">
                    {pt.index !== null ? pt.index.toFixed(1) : "—"}
                  </td>
                  <td className="px-2 py-1 text-right text-zinc-700">
                    {formatNumber(pt.avgPerSensor)}
                  </td>
                  <td className="px-2 py-1 text-right text-zinc-500">
                    {pt.activeSensors}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : chartCalc ? (
        <div className="mt-1.5 rounded-lg border border-zinc-200 bg-white p-2">
          <svg
            viewBox={`0 0 ${chartCalc.W} ${chartCalc.H}`}
            className="w-full overflow-visible select-none"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="0%"
                  stopColor={effectiveMode === "index" ? "#0d9488" : "#18181b"}
                  stopOpacity="0.26"
                />
                <stop
                  offset="100%"
                  stopColor={effectiveMode === "index" ? "#0d9488" : "#18181b"}
                  stopOpacity="0.02"
                />
              </linearGradient>
            </defs>

            {/* Horizontal grid lines */}
            {[0, 0.5, 1].map((frac) => {
              const v = chartCalc.yMax * frac;
              const y = chartCalc.padT + chartCalc.plotH * (1 - frac);
              return (
                <g key={frac}>
                  <line
                    x1={chartCalc.padL}
                    y1={y}
                    x2={chartCalc.W - chartCalc.padR}
                    y2={y}
                    stroke="#e4e4e7"
                    strokeWidth="0.8"
                  />
                  <text
                    x={chartCalc.padL - 4}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-zinc-400 font-mono text-[8.5px] tabular-nums"
                  >
                    {effectiveMode === "index" ? Math.round(v) : formatCompact(v)}
                  </text>
                </g>
              );
            })}

            {/* Base 100 dashed line */}
            {effectiveMode === "index" && chartCalc.yMax >= 100 && (
              <line
                x1={chartCalc.padL}
                y1={
                  chartCalc.padT +
                  chartCalc.plotH * (1 - 100 / chartCalc.yMax)
                }
                x2={chartCalc.W - chartCalc.padR}
                y2={
                  chartCalc.padT +
                  chartCalc.plotH * (1 - 100 / chartCalc.yMax)
                }
                stroke="#0f766e"
                strokeWidth="0.9"
                strokeDasharray="3 3"
                opacity="0.55"
              />
            )}

            {/* COVID band 2020-2021 */}
            {chartCalc.covidStartIdx >= 0 && chartCalc.covidEndIdx >= 0 && (
              <g>
                <rect
                  x={chartCalc.pointMeta[chartCalc.covidStartIdx].x - 6}
                  y={chartCalc.padT}
                  width={
                    chartCalc.pointMeta[chartCalc.covidEndIdx].x -
                    chartCalc.pointMeta[chartCalc.covidStartIdx].x +
                    12
                  }
                  height={chartCalc.plotH}
                  fill="#fef3c7"
                  opacity="0.55"
                  rx="2"
                />
                <text
                  x={
                    (chartCalc.pointMeta[chartCalc.covidStartIdx].x +
                      chartCalc.pointMeta[chartCalc.covidEndIdx].x) *
                    0.5
                  }
                  y={chartCalc.padT + 8}
                  textAnchor="middle"
                  className="fill-amber-700 font-mono text-[7px] font-semibold"
                >
                  COVID
                </text>
              </g>
            )}

            {/* Area & line */}
            {chartCalc.areaPath && (
              <path d={chartCalc.areaPath} fill={`url(#${gradId})`} />
            )}
            {chartCalc.linePath && (
              <path
                d={chartCalc.linePath}
                fill="none"
                stroke={effectiveMode === "index" ? "#0f766e" : "#18181b"}
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {/* Mini active-sensors bar strip */}
            {chartCalc.pointMeta.map((m) => {
              const barH = Math.max(
                2,
                (m.pt.activeSensors / chartCalc.maxSensors) *
                  chartCalc.sensorBarH
              );
              return (
                <rect
                  key={`sb-${m.pt.year}`}
                  x={m.x - 4}
                  y={chartCalc.sensorBarTop + chartCalc.sensorBarH - barH}
                  width={8}
                  height={barH}
                  rx="1.5"
                  fill="#d4d4d8"
                />
              );
            })}

            {/* Hover crosshair */}
            {hoveredIdx !== null && chartCalc.pointMeta[hoveredIdx] && (
              <line
                x1={chartCalc.pointMeta[hoveredIdx].x}
                y1={chartCalc.padT}
                x2={chartCalc.pointMeta[hoveredIdx].x}
                y2={chartCalc.sensorBarTop + chartCalc.sensorBarH}
                stroke="#71717a"
                strokeWidth="0.9"
                strokeDasharray="2 2"
              />
            )}

            {/* Points & invisible wide hit targets */}
            {chartCalc.pointMeta.map((m, i) => {
              const isSelected = isTimelineMode && m.pt.year === selectedYear;
              const isHov = hoveredIdx === i;
              const colW =
                history.length > 1
                  ? chartCalc.plotW / Math.max(1, history.length - 1)
                  : chartCalc.plotW;
              return (
                <g
                  key={m.pt.year}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredIdx(i)}
                  onFocus={() => setHoveredIdx(i)}
                  onClick={() => onSelectYear?.(m.pt.year)}
                  tabIndex={0}
                  role="button"
                  aria-label={`${m.pt.year} : ${m.pt.index !== null ? `Indice ${m.pt.index.toFixed(1)}, ` : ""}${formatNumber(m.pt.avgPerSensor)} piétons/h, ${m.pt.activeSensors} capteurs`}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectYear?.(m.pt.year);
                    }
                  }}
                >
                  <rect
                    x={m.x - colW * 0.5}
                    y={chartCalc.padT}
                    width={colW}
                    height={chartCalc.H - chartCalc.padT}
                    fill="transparent"
                  />
                  {m.val !== null && (
                    <circle
                      cx={m.x}
                      cy={m.y}
                      r={isSelected ? 4.2 : isHov ? 3.8 : 2.3}
                      fill={
                        isSelected
                          ? "#f97316"
                          : effectiveMode === "index"
                            ? "#0f766e"
                            : "#18181b"
                      }
                      stroke="#ffffff"
                      strokeWidth="1.2"
                    />
                  )}
                </g>
              );
            })}

            {/* Dynamic X-axis labels */}
            {history.length > 0 && (
              <>
                <text
                  x={chartCalc.pointMeta[0].x}
                  y={chartCalc.H - 2}
                  textAnchor="start"
                  className="fill-zinc-500 font-mono text-[8.5px] tabular-nums"
                >
                  {history[0].year} ({history[0].activeSensors}c)
                </text>
                {history.length > 2 && (
                  <text
                    x={
                      chartCalc.pointMeta[Math.floor((history.length - 1) / 2)]
                        .x
                    }
                    y={chartCalc.H - 2}
                    textAnchor="middle"
                    className="fill-zinc-400 font-mono text-[8.5px] tabular-nums"
                  >
                    {history[Math.floor((history.length - 1) / 2)].year}
                  </text>
                )}
                {history.length > 1 && (
                  <text
                    x={chartCalc.pointMeta[history.length - 1].x}
                    y={chartCalc.H - 2}
                    textAnchor="end"
                    className="fill-zinc-500 font-mono text-[8.5px] tabular-nums"
                  >
                    {history[history.length - 1].year} (
                    {history[history.length - 1].activeSensors}c)
                  </text>
                )}
              </>
            )}
          </svg>
        </div>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. SensorYearlyChart                                                       */
/* -------------------------------------------------------------------------- */

interface SensorYearlyChartProps {
  yearlyHistory: SensorYearlyPoint[];
  avg2019?: number | null;
  onSelectYear?: (year: number) => void;
}

export function SensorYearlyChart({
  yearlyHistory,
  avg2019,
  onSelectYear,
}: SensorYearlyChartProps) {
  const hatchId = useId();
  const [showTable, setShowTable] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const calc = useMemo(() => {
    if (yearlyHistory.length === 0) return null;
    const W = 340;
    const H = 148;
    const padL = 32;
    const padR = 8;
    const padT = 10;
    const plotH = 108;
    const plotW = W - padL - padR;

    const allVals = yearlyHistory.flatMap((y) => [
      y.avgHourly,
      y.weekdayAvg ?? 0,
      y.weekendAvg ?? 0,
    ]);
    const yMax = niceCeil(Math.max(10, avg2019 ?? 0, ...allVals));
    const slotW = plotW / yearlyHistory.length;
    const barW = Math.max(4, Math.min(18, slotW * 0.68));
    const yAt = (v: number) => padT + plotH - (v / yMax) * plotH;

    const wdPts: Array<[number, number]> = [];
    const wePts: Array<[number, number]> = [];
    yearlyHistory.forEach((pt, i) => {
      const cx = padL + (i + 0.5) * slotW;
      if (pt.weekdayAvg !== null) wdPts.push([cx, yAt(pt.weekdayAvg)]);
      if (pt.weekendAvg !== null) wePts.push([cx, yAt(pt.weekendAvg)]);
    });

    const covidStartIdx = yearlyHistory.findIndex((y) => y.year === 2020);
    const covidEndIdx = yearlyHistory.findIndex((y) => y.year === 2021);

    return {
      W,
      H,
      padL,
      padR,
      padT,
      plotH,
      plotW,
      slotW,
      barW,
      yMax,
      yAt,
      wdPath: buildSmoothSvgPath(wdPts),
      wePath: buildSmoothSvgPath(wePts),
      covidStartIdx,
      covidEndIdx,
    };
  }, [yearlyHistory, avg2019]);

  const hovered =
    hoveredIdx !== null ? yearlyHistory[hoveredIdx] ?? null : null;

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
          Évolution annuelle
        </h3>
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[10px] tabular-nums text-zinc-600">
            {hovered
              ? `${hovered.year} : ${formatNumber(hovered.avgHourly)}/h (${Math.round(hovered.coverage * 100)}% couv.)`
              : `${yearlyHistory.length} années`}
          </span>
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            title={showTable ? "Voir le graphique" : "Voir le tableau"}
            aria-pressed={showTable}
            className={`inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded border transition ${
              showTable
                ? "border-zinc-900 bg-zinc-900 text-white"
                : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400"
            }`}
          >
            <Table2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {showTable ? (
        <div className="mt-1.5 max-h-40 overflow-y-auto rounded-lg border border-zinc-200 bg-white">
          <table className="w-full text-left font-mono text-[10px] tabular-nums">
            <thead className="sticky top-0 bg-zinc-50 text-zinc-500">
              <tr>
                <th className="px-2 py-1">An</th>
                <th className="px-2 py-1 text-right">Moy/h</th>
                <th className="px-2 py-1 text-right">Sem</th>
                <th className="px-2 py-1 text-right">WE</th>
                <th className="px-2 py-1 text-right">Couv.</th>
              </tr>
            </thead>
            <tbody>
              {yearlyHistory.map((pt) => (
                <tr
                  key={pt.year}
                  onClick={() => onSelectYear?.(pt.year)}
                  className="cursor-pointer border-t border-zinc-100 hover:bg-zinc-50"
                >
                  <td className="px-2 py-1 font-semibold text-zinc-900">
                    {pt.year}
                  </td>
                  <td className="px-2 py-1 text-right">
                    {formatNumber(pt.avgHourly)}
                  </td>
                  <td className="px-2 py-1 text-right text-blue-600">
                    {pt.weekdayAvg !== null ? formatNumber(pt.weekdayAvg) : "—"}
                  </td>
                  <td className="px-2 py-1 text-right text-violet-600">
                    {pt.weekendAvg !== null ? formatNumber(pt.weekendAvg) : "—"}
                  </td>
                  <td className="px-2 py-1 text-right text-zinc-500">
                    {Math.round(pt.coverage * 100)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : calc ? (
        <div className="mt-1.5 rounded-lg border border-zinc-200 bg-white p-2">
          <svg
            viewBox={`0 0 ${calc.W} ${calc.H}`}
            className="w-full overflow-visible select-none"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            <defs>
              <pattern
                id={hatchId}
                width="4"
                height="4"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="4"
                  stroke="#ffffff"
                  strokeWidth="1.5"
                  opacity="0.55"
                />
              </pattern>
            </defs>

            {[0, 0.5, 1].map((frac) => {
              const v = calc.yMax * frac;
              const y = calc.padT + calc.plotH * (1 - frac);
              return (
                <g key={frac}>
                  <line
                    x1={calc.padL}
                    y1={y}
                    x2={calc.W - calc.padR}
                    y2={y}
                    stroke="#e4e4e7"
                    strokeWidth="0.8"
                  />
                  <text
                    x={calc.padL - 4}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-zinc-400 font-mono text-[8.5px] tabular-nums"
                  >
                    {formatCompact(v)}
                  </text>
                </g>
              );
            })}

            {calc.covidStartIdx >= 0 && calc.covidEndIdx >= 0 && (
              <rect
                x={calc.padL + calc.covidStartIdx * calc.slotW}
                y={calc.padT}
                width={
                  (calc.covidEndIdx - calc.covidStartIdx + 1) * calc.slotW
                }
                height={calc.plotH}
                fill="#fef3c7"
                opacity="0.6"
                rx="2"
              />
            )}

            {avg2019 != null && avg2019 > 0 && (
              <line
                x1={calc.padL}
                y1={calc.yAt(avg2019)}
                x2={calc.W - calc.padR}
                y2={calc.yAt(avg2019)}
                stroke="#0f766e"
                strokeWidth="0.9"
                strokeDasharray="3 3"
                opacity="0.65"
              />
            )}

            {yearlyHistory.map((pt, i) => {
              const cx = calc.padL + (i + 0.5) * calc.slotW;
              const yTop = calc.yAt(pt.avgHourly);
              const barH = Math.max(2, calc.padT + calc.plotH - yTop);
              const isCovid = pt.year === 2020 || pt.year === 2021;
              const isPartial = pt.coverage < 0.75;
              const isHov = hoveredIdx === i;
              return (
                <g
                  key={pt.year}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredIdx(i)}
                  onFocus={() => setHoveredIdx(i)}
                  onClick={() => onSelectYear?.(pt.year)}
                  tabIndex={0}
                  role="button"
                  aria-label={`${pt.year} : ${formatNumber(pt.avgHourly)} piétons/h, ${pt.validDays} jours valides (${Math.round(pt.coverage * 100)}%)`}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectYear?.(pt.year);
                    }
                  }}
                >
                  <rect
                    x={calc.padL + i * calc.slotW}
                    y={calc.padT}
                    width={calc.slotW}
                    height={calc.plotH}
                    fill="transparent"
                  />
                  <rect
                    x={cx - calc.barW * 0.5}
                    y={yTop}
                    width={calc.barW}
                    height={barH}
                    rx="1.5"
                    fill={
                      isHov
                        ? "#059669"
                        : isCovid
                          ? "#f59e0b"
                          : "#d4d4d8"
                    }
                  />
                  {isPartial && (
                    <rect
                      x={cx - calc.barW * 0.5}
                      y={yTop}
                      width={calc.barW}
                      height={barH}
                      rx="1.5"
                      fill={`url(#${hatchId})`}
                    />
                  )}
                </g>
              );
            })}

            {calc.wdPath && (
              <path
                d={calc.wdPath}
                fill="none"
                stroke="#2563eb"
                strokeWidth="1.7"
                pointerEvents="none"
              />
            )}
            {calc.wePath && (
              <path
                d={calc.wePath}
                fill="none"
                stroke="#7c3aed"
                strokeWidth="1.7"
                pointerEvents="none"
              />
            )}

            <text
              x={calc.padL}
              y={calc.H - 4}
              textAnchor="start"
              className="fill-zinc-500 font-mono text-[8.5px] tabular-nums"
            >
              {yearlyHistory[0].year}
            </text>
            {yearlyHistory.length > 2 && (
              <text
                x={calc.padL + calc.plotW * 0.5}
                y={calc.H - 4}
                textAnchor="middle"
                className="fill-zinc-400 font-mono text-[8.5px] tabular-nums"
              >
                {yearlyHistory[Math.floor((yearlyHistory.length - 1) / 2)].year}
              </text>
            )}
            {yearlyHistory.length > 1 && (
              <text
                x={calc.W - calc.padR}
                y={calc.H - 4}
                textAnchor="end"
                className="fill-zinc-500 font-mono text-[8.5px] tabular-nums"
              >
                {yearlyHistory[yearlyHistory.length - 1].year}
              </text>
            )}
          </svg>
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[9.5px] text-zinc-500">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-xs bg-zinc-300" />
                Moy./h
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-0.5 w-2.5 bg-blue-600" />
                Sem.
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-0.5 w-2.5 bg-violet-600" />
                WE
              </span>
            </div>
            <span>Hachuré = couv. &lt;75%</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. DiurnalProfileChart                                                     */
/* -------------------------------------------------------------------------- */

interface DiurnalProfileChartProps {
  heatmap: HeatmapCell[];
  weekdayPeakHour?: number | null;
  weekendPeakHour?: number | null;
}

export function DiurnalProfileChart({
  heatmap,
  weekdayPeakHour,
  weekendPeakHour,
}: DiurnalProfileChartProps) {
  const [hoveredHour, setHoveredHour] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  const profile = useMemo(() => {
    const wdSum = new Array<number>(24).fill(0);
    const wdCnt = new Array<number>(24).fill(0);
    const weSum = new Array<number>(24).fill(0);
    const weCnt = new Array<number>(24).fill(0);

    for (const c of heatmap) {
      if (c.hour < 0 || c.hour > 23) continue;
      if (c.isodow <= 5) {
        wdSum[c.hour] += c.avgCount;
        wdCnt[c.hour] += 1;
      } else {
        weSum[c.hour] += c.avgCount;
        weCnt[c.hour] += 1;
      }
    }

    return Array.from({ length: 24 }, (_, h) => ({
      hour: h,
      weekday: wdCnt[h] > 0 ? wdSum[h] / wdCnt[h] : 0,
      weekend: weCnt[h] > 0 ? weSum[h] / weCnt[h] : 0,
    }));
  }, [heatmap]);

  const calc = useMemo(() => {
    const W = 340;
    const H = 128;
    const padL = 32;
    const padR = 8;
    const padT = 10;
    const plotH = 92;
    const plotW = W - padL - padR;

    const yMax = niceCeil(
      Math.max(10, ...profile.flatMap((p) => [p.weekday, p.weekend]))
    );
    const xAt = (h: number) => padL + (h / 23) * plotW;
    const yAt = (v: number) => padT + plotH - (v / yMax) * plotH;

    const wdPts = profile.map((p): [number, number] => [xAt(p.hour), yAt(p.weekday)]);
    const wePts = profile.map((p): [number, number] => [xAt(p.hour), yAt(p.weekend)]);
    const wdPath = buildSmoothSvgPath(wdPts);
    const wePath = buildSmoothSvgPath(wePts);
    const wdArea = `${wdPath} L ${xAt(23).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${padL} ${(padT + plotH).toFixed(1)} Z`;
    const weArea = `${wePath} L ${xAt(23).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${padL} ${(padT + plotH).toFixed(1)} Z`;

    return { W, H, padL, padR, padT, plotH, plotW, yMax, xAt, yAt, wdPath, wePath, wdArea, weArea };
  }, [profile]);

  const activePoint = hoveredHour !== null ? profile[hoveredHour] : null;

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
          Rythme 24h · Semaine vs WE
        </h3>
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[10px] tabular-nums text-zinc-600">
            {activePoint
              ? `${formatHour(activePoint.hour)} · Sem ${formatNumber(activePoint.weekday)} · WE ${formatNumber(activePoint.weekend)}`
              : weekdayPeakHour != null && weekendPeakHour != null
                ? `Pics ${formatHour(weekdayPeakHour)} / ${formatHour(weekendPeakHour)}`
                : "Survolez"}
          </span>
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            title={showTable ? "Voir le graphique" : "Voir le tableau"}
            aria-pressed={showTable}
            className={`inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded border transition ${
              showTable
                ? "border-zinc-900 bg-zinc-900 text-white"
                : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400"
            }`}
          >
            <Table2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {showTable ? (
        <div className="mt-1.5 max-h-36 overflow-y-auto rounded-lg border border-zinc-200 bg-white">
          <table className="w-full text-left font-mono text-[10px] tabular-nums">
            <thead className="sticky top-0 bg-zinc-50 text-zinc-500">
              <tr>
                <th className="px-2 py-1">Heure</th>
                <th className="px-2 py-1 text-right text-blue-600">Semaine/h</th>
                <th className="px-2 py-1 text-right text-violet-600">Week-end/h</th>
              </tr>
            </thead>
            <tbody>
              {profile.map((p) => (
                <tr key={p.hour} className="border-t border-zinc-100">
                  <td className="px-2 py-0.5 font-semibold">{formatHour(p.hour)}</td>
                  <td className="px-2 py-0.5 text-right">{formatNumber(p.weekday)}</td>
                  <td className="px-2 py-0.5 text-right">{formatNumber(p.weekend)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="mt-1.5 rounded-lg border border-zinc-200 bg-white p-2">
          <svg
            viewBox={`0 0 ${calc.W} ${calc.H}`}
            className="w-full overflow-visible select-none"
            onMouseLeave={() => setHoveredHour(null)}
          >
            {[0, 0.5, 1].map((frac) => {
              const v = calc.yMax * frac;
              const y = calc.padT + calc.plotH * (1 - frac);
              return (
                <g key={frac}>
                  <line
                    x1={calc.padL}
                    y1={y}
                    x2={calc.W - calc.padR}
                    y2={y}
                    stroke="#e4e4e7"
                    strokeWidth="0.8"
                  />
                  <text
                    x={calc.padL - 4}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-zinc-400 font-mono text-[8.5px] tabular-nums"
                  >
                    {formatCompact(v)}
                  </text>
                </g>
              );
            })}

            <path d={calc.wdArea} fill="#2563eb" opacity="0.10" />
            <path d={calc.weArea} fill="#7c3aed" opacity="0.10" />
            <path d={calc.wdPath} fill="none" stroke="#2563eb" strokeWidth="1.9" />
            <path d={calc.wePath} fill="none" stroke="#7c3aed" strokeWidth="1.9" />

            {weekdayPeakHour != null && profile[weekdayPeakHour] && (
              <circle
                cx={calc.xAt(weekdayPeakHour)}
                cy={calc.yAt(profile[weekdayPeakHour].weekday)}
                r="3.2"
                fill="#2563eb"
                stroke="#ffffff"
                strokeWidth="1.2"
              />
            )}
            {weekendPeakHour != null && profile[weekendPeakHour] && (
              <circle
                cx={calc.xAt(weekendPeakHour)}
                cy={calc.yAt(profile[weekendPeakHour].weekend)}
                r="3.2"
                fill="#7c3aed"
                stroke="#ffffff"
                strokeWidth="1.2"
              />
            )}

            {hoveredHour !== null && (
              <g pointerEvents="none">
                <line
                  x1={calc.xAt(hoveredHour)}
                  y1={calc.padT}
                  x2={calc.xAt(hoveredHour)}
                  y2={calc.padT + calc.plotH}
                  stroke="#71717a"
                  strokeWidth="0.9"
                  strokeDasharray="2 2"
                />
                <circle
                  cx={calc.xAt(hoveredHour)}
                  cy={calc.yAt(profile[hoveredHour].weekday)}
                  r="3.5"
                  fill="#2563eb"
                  stroke="#ffffff"
                  strokeWidth="1.2"
                />
                <circle
                  cx={calc.xAt(hoveredHour)}
                  cy={calc.yAt(profile[hoveredHour].weekend)}
                  r="3.5"
                  fill="#7c3aed"
                  stroke="#ffffff"
                  strokeWidth="1.2"
                />
              </g>
            )}

            {profile.map((p) => {
              const colW = calc.plotW / 24;
              return (
                <rect
                  key={p.hour}
                  x={calc.xAt(p.hour) - colW * 0.5}
                  y={calc.padT}
                  width={colW}
                  height={calc.plotH}
                  fill="transparent"
                  className="cursor-crosshair"
                  onMouseEnter={() => setHoveredHour(p.hour)}
                  onFocus={() => setHoveredHour(p.hour)}
                  tabIndex={0}
                  aria-label={`${formatHour(p.hour)} : Semaine ${formatNumber(p.weekday)}/h, Week-end ${formatNumber(p.weekend)}/h`}
                />
              );
            })}

            {[0, 6, 12, 18, 23].map((h) => (
              <text
                key={h}
                x={calc.xAt(h)}
                y={calc.H - 3}
                textAnchor={h === 0 ? "start" : h === 23 ? "end" : "middle"}
                className="fill-zinc-400 font-mono text-[8.5px] tabular-nums"
              >
                {String(h).padStart(2, "0")}h
              </text>
            ))}
          </svg>
          <div className="mt-1 flex items-center gap-3 text-[9.5px] text-zinc-500">
            <span className="inline-flex items-center gap-1">
              <span className="h-0.5 w-2.5 bg-blue-600" />
              Semaine (Lun–Ven)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-0.5 w-2.5 bg-violet-600" />
              Week-end (Sam–Dim)
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. WeeklyHeatmapChart                                                      */
/* -------------------------------------------------------------------------- */

interface WeeklyHeatmapChartProps {
  heatmap: HeatmapCell[];
}

export function WeeklyHeatmapChart({ heatmap }: WeeklyHeatmapChartProps) {
  const [hoveredCell, setHoveredCell] = useState<HeatmapCell | null>(null);
  const [showTable, setShowTable] = useState(false);

  const maxCount = useMemo(
    () => Math.max(1, ...heatmap.map((c) => c.avgCount)),
    [heatmap]
  );

  const hasUnobserved = useMemo(
    () => heatmap.some((c) => c.observed === false),
    [heatmap]
  );

  const cellLookup = useMemo(() => {
    const map = new Map<string, HeatmapCell>();
    for (const c of heatmap) map.set(`${c.isodow}-${c.hour}`, c);
    return map;
  }, [heatmap]);

  const peakPct = hoveredCell
    ? Math.round((hoveredCell.avgCount / maxCount) * 100)
    : null;

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
          Heatmap 7j × 24h
        </h3>
        <div className="flex items-center gap-1.5">
          <span className="truncate font-mono text-[10px] tabular-nums text-zinc-600">
            {hoveredCell
              ? hoveredCell.observed === false
                ? `${DAY_LABELS[hoveredCell.isodow - 1]} ${formatHour(hoveredCell.hour)} · Non mesuré`
                : `${DAY_LABELS[hoveredCell.isodow - 1]} ${formatHour(hoveredCell.hour)} · ${formatNumber(hoveredCell.avgCount)}/h (${peakPct}%)`
              : "Survolez une case"}
          </span>
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            title={showTable ? "Voir la grille" : "Voir le tableau"}
            aria-pressed={showTable}
            className={`inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded border transition ${
              showTable
                ? "border-zinc-900 bg-zinc-900 text-white"
                : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400"
            }`}
          >
            <Table2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {showTable ? (
        <div className="mt-1.5 max-h-40 overflow-x-auto overflow-y-auto rounded-lg border border-zinc-200 bg-white">
          <table className="w-full text-left font-mono text-[9.5px] tabular-nums">
            <thead className="sticky top-0 bg-zinc-50 text-zinc-500">
              <tr>
                <th className="px-1.5 py-1">Jour</th>
                {[0, 6, 9, 12, 15, 18, 21].map((h) => (
                  <th key={h} className="px-1.5 py-1 text-right">
                    {String(h).padStart(2, "0")}h
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {DAY_LABELS.map((dayName, idx) => {
                const isodow = idx + 1;
                return (
                  <tr key={dayName} className="border-t border-zinc-100">
                    <td className="px-1.5 py-0.5 font-semibold">{dayName}</td>
                    {[0, 6, 9, 12, 15, 18, 21].map((h) => {
                      const c = cellLookup.get(`${isodow}-${h}`);
                      const isObs = c?.observed !== false;
                      return (
                        <td
                          key={h}
                          className={`px-1.5 py-0.5 text-right ${
                            isObs ? "" : "text-zinc-400"
                          }`}
                        >
                          {isObs ? formatNumber(c?.avgCount ?? 0) : "—"}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          className="mt-1.5 space-y-1 rounded-lg border border-zinc-200 bg-white p-2"
          onMouseLeave={() => setHoveredCell(null)}
        >
          {DAY_LABELS.map((dayName, dayIdx) => {
            const isodow = dayIdx + 1;
            const rowCells = Array.from({ length: 24 }, (_, h) =>
              cellLookup.get(`${isodow}-${h}`) ?? {
                isodow,
                hour: h,
                avgCount: 0,
                avgDir1: null,
                avgDir2: null,
              }
            );
            return (
              <div
                key={dayName}
                className={`flex items-center gap-1.5 ${
                  isodow === 6 ? "border-t border-zinc-100 pt-1" : ""
                }`}
              >
                <span className="w-6 font-mono text-[10px] font-semibold text-zinc-500">
                  {dayName}
                </span>
                <div className="grid flex-1 grid-cols-24 gap-[1.5px]">
                  {rowCells.map((cell) => {
                    const isObserved = cell.observed !== false;
                    return (
                      <button
                        key={`${cell.isodow}-${cell.hour}`}
                        type="button"
                        onMouseEnter={() => setHoveredCell(cell)}
                        onFocus={() => setHoveredCell(cell)}
                        aria-label={
                          isObserved
                            ? `${dayName} ${formatHour(cell.hour)} : ${formatNumber(cell.avgCount)} piétons/h`
                            : `${dayName} ${formatHour(cell.hour)} : non mesuré`
                        }
                        className="h-3.5 cursor-crosshair rounded-[2px] border border-black/5 transition hover:ring-1 hover:ring-zinc-900 focus:ring-1 focus:ring-zinc-900 focus:outline-none"
                        style={
                          isObserved
                            ? {
                                backgroundColor: heatmapWarmColor(
                                  cell.avgCount / maxCount
                                ),
                              }
                            : {
                                backgroundImage:
                                  "repeating-linear-gradient(45deg, #f4f4f5, #f4f4f5 3px, #e4e4e7 3px, #e4e4e7 6px)",
                              }
                        }
                      />
                    );
                  })}
                </div>
              </div>
            );
          })}
          <div className="flex items-center justify-between pt-1 pl-7 font-mono text-[9px] tabular-nums text-zinc-400">
            <span>00h</span>
            <span>06h</span>
            <span>12h</span>
            <span>18h</span>
            <span>23h</span>
          </div>
          <div className="flex items-center justify-between pt-0.5 text-[9px] text-zinc-500 tabular-nums">
            <span>
              {hoveredCell &&
              hoveredCell.avgDir1 !== null &&
              hoveredCell.avgDir2 !== null
                ? `Dir.1 ${Math.round(hoveredCell.avgDir1)}/h · Dir.2 ${Math.round(hoveredCell.avgDir2)}/h`
                : "0"}
            </span>
            <div className="flex items-center gap-1">
              {hasUnobserved && (
                <span className="mr-1.5 inline-flex items-center gap-1 text-zinc-500">
                  <span
                    className="h-2 w-2.5 rounded-xs border border-zinc-300"
                    style={{
                      backgroundImage:
                        "repeating-linear-gradient(45deg, #f4f4f5, #f4f4f5 2px, #d4d4d8 2px, #d4d4d8 4px)",
                    }}
                  />
                  Non mesuré
                </span>
              )}
              <span className="h-2 w-2.5 rounded-xs border border-zinc-200 bg-[#faf8f5]" />
              <span className="h-2 w-2.5 rounded-xs bg-[#fcd34d]" />
              <span className="h-2 w-2.5 rounded-xs bg-[#f97316]" />
              <span className="h-2 w-2.5 rounded-xs bg-[#dc2626]" />
              <span className="h-2 w-2.5 rounded-xs bg-[#6d101a]" />
              <span>Pic {formatNumber(maxCount)}/h</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. DirectionalFlowChart                                                    */
/* -------------------------------------------------------------------------- */

interface DirectionalFlowChartProps {
  hourlyDirection: SensorHourlyDirectionPoint[];
  direction1Label: string | null;
  direction2Label: string | null;
}

export function DirectionalFlowChart({
  hourlyDirection,
  direction1Label,
  direction2Label,
}: DirectionalFlowChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  const d1Name = direction1Label ?? "Direction 1";
  const d2Name = direction2Label ?? "Direction 2";

  const calc = useMemo(() => {
    if (hourlyDirection.length === 0) return null;
    const W = 340;
    const H = 122;
    const padL = 32;
    const padR = 8;
    const padT = 8;
    const padB = 16;
    const plotH = H - padT - padB;
    const yMid = padT + plotH * 0.5;
    const halfH = plotH * 0.5;
    const plotW = W - padL - padR;

    const maxHalf = niceCeil(
      Math.max(
        10,
        ...hourlyDirection.flatMap((d) => [d.avgDir1, d.avgDir2])
      )
    );
    const slotW = plotW / 24;
    const barW = Math.max(3, slotW * 0.72);
    return { W, H, padL, padR, padT, yMid, halfH, plotW, maxHalf, slotW, barW };
  }, [hourlyDirection]);

  const hovered =
    hoveredIdx !== null ? hourlyDirection[hoveredIdx] ?? null : null;

  if (hourlyDirection.length === 0) return null;

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
          Flux miroirs ({d1Name} vs {d2Name})
        </h3>
        <button
          type="button"
          onClick={() => setShowTable((v) => !v)}
          title={showTable ? "Voir le graphique" : "Voir le tableau"}
          aria-pressed={showTable}
          className={`inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded border transition ${
            showTable
              ? "border-zinc-900 bg-zinc-900 text-white"
              : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400"
          }`}
        >
          <Table2 className="h-3 w-3" />
        </button>
      </div>

      <div className="mt-0.5 font-mono text-[10px] tabular-nums text-zinc-600">
        {hovered
          ? `${formatHour(hovered.hour)} · ${d1Name}: ${formatNumber(hovered.avgDir1)}/h (${Math.round(hovered.dir1Pct)}%) · ${d2Name}: ${formatNumber(hovered.avgDir2)}/h · Solde ${hovered.avgDir1 - hovered.avgDir2 >= 0 ? "+" : ""}${Math.round(hovered.avgDir1 - hovered.avgDir2)}`
          : "Volumes horaires opposés (haut vs bas)"}
      </div>

      {showTable ? (
        <div className="mt-1.5 max-h-36 overflow-y-auto rounded-lg border border-zinc-200 bg-white">
          <table className="w-full text-left font-mono text-[10px] tabular-nums">
            <thead className="sticky top-0 bg-zinc-50 text-zinc-500">
              <tr>
                <th className="px-2 py-1">Heure</th>
                <th className="px-2 py-1 text-right text-teal-700">{d1Name}</th>
                <th className="px-2 py-1 text-right text-rose-600">{d2Name}</th>
                <th className="px-2 py-1 text-right">% D1</th>
              </tr>
            </thead>
            <tbody>
              {hourlyDirection.map((d) => (
                <tr key={d.hour} className="border-t border-zinc-100">
                  <td className="px-2 py-0.5 font-semibold">{formatHour(d.hour)}</td>
                  <td className="px-2 py-0.5 text-right">{formatNumber(d.avgDir1)}</td>
                  <td className="px-2 py-0.5 text-right">{formatNumber(d.avgDir2)}</td>
                  <td className="px-2 py-0.5 text-right">{Math.round(d.dir1Pct)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : calc ? (
        <div className="mt-1.5 rounded-lg border border-zinc-200 bg-white p-2">
          <svg
            viewBox={`0 0 ${calc.W} ${calc.H}`}
            className="w-full overflow-visible select-none"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            {/* Top, mid, bottom guides */}
            <line
              x1={calc.padL}
              y1={calc.padT}
              x2={calc.W - calc.padR}
              y2={calc.padT}
              stroke="#f4f4f5"
              strokeWidth="0.8"
            />
            <line
              x1={calc.padL}
              y1={calc.yMid}
              x2={calc.W - calc.padR}
              y2={calc.yMid}
              stroke="#a1a1aa"
              strokeWidth="0.9"
            />
            <line
              x1={calc.padL}
              y1={calc.yMid + calc.halfH}
              x2={calc.W - calc.padR}
              y2={calc.yMid + calc.halfH}
              stroke="#f4f4f5"
              strokeWidth="0.8"
            />
            <text
              x={calc.padL - 4}
              y={calc.padT + 6}
              textAnchor="end"
              className="fill-teal-700 font-mono text-[8px] tabular-nums"
            >
              +{formatCompact(calc.maxHalf)}
            </text>
            <text
              x={calc.padL - 4}
              y={calc.yMid + 3}
              textAnchor="end"
              className="fill-zinc-400 font-mono text-[8px] tabular-nums"
            >
              0
            </text>
            <text
              x={calc.padL - 4}
              y={calc.yMid + calc.halfH}
              textAnchor="end"
              className="fill-rose-600 font-mono text-[8px] tabular-nums"
            >
              -{formatCompact(calc.maxHalf)}
            </text>

            {hourlyDirection.map((d, i) => {
              const x = calc.padL + (d.hour + 0.5) * calc.slotW - calc.barW * 0.5;
              const h1 = (d.avgDir1 / calc.maxHalf) * calc.halfH;
              const h2 = (d.avgDir2 / calc.maxHalf) * calc.halfH;
              const isHov = hoveredIdx === i;
              return (
                <g
                  key={d.hour}
                  className="cursor-crosshair"
                  onMouseEnter={() => setHoveredIdx(i)}
                  onFocus={() => setHoveredIdx(i)}
                  tabIndex={0}
                  aria-label={`${formatHour(d.hour)} : ${d1Name} ${formatNumber(d.avgDir1)}/h, ${d2Name} ${formatNumber(d.avgDir2)}/h`}
                >
                  <rect
                    x={calc.padL + d.hour * calc.slotW}
                    y={calc.padT}
                    width={calc.slotW}
                    height={calc.halfH * 2}
                    fill={isHov ? "rgba(24,24,27,0.05)" : "transparent"}
                  />
                  <rect
                    x={x}
                    y={calc.yMid - h1}
                    width={calc.barW}
                    height={Math.max(0.8, h1)}
                    rx="1"
                    fill={isHov ? "#0f766e" : "#14b8a6"}
                  />
                  <rect
                    x={x}
                    y={calc.yMid}
                    width={calc.barW}
                    height={Math.max(0.8, h2)}
                    rx="1"
                    fill={isHov ? "#be123c" : "#f43f5e"}
                  />
                </g>
              );
            })}

            {[0, 6, 12, 18, 23].map((h) => (
              <text
                key={h}
                x={calc.padL + (h + 0.5) * calc.slotW}
                y={calc.H - 2}
                textAnchor="middle"
                className="fill-zinc-400 font-mono text-[8.5px] tabular-nums"
              >
                {String(h).padStart(2, "0")}h
              </text>
            ))}
          </svg>
          <div className="mt-1 flex items-center justify-between text-[10px] font-medium text-zinc-600">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-xs bg-teal-500" />
              {d1Name} (haut)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-xs bg-rose-500" />
              {d2Name} (bas)
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 6. SeasonalityChart                                                        */
/* -------------------------------------------------------------------------- */

interface SeasonalityChartProps {
  seasonality: MonthlySeasonalityPoint[];
  hemisphere?: "north" | "south";
}

export function SeasonalityChart({
  seasonality,
  hemisphere = "north",
}: SeasonalityChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const validMonths = useMemo(
    () => seasonality.filter((m) => m.validYears > 0),
    [seasonality]
  );

  if (validMonths.length === 0) return null;

  const maxAvg = Math.max(1, ...validMonths.map((m) => m.avgHourly));
  const minAvg = Math.min(...validMonths.map((m) => m.avgHourly));
  const peakMonth = validMonths.reduce(
    (best, cur) => (cur.avgHourly > best.avgHourly ? cur : best),
    validMonths[0]
  );
  const lowMonth = validMonths.reduce(
    (best, cur) => (cur.avgHourly < best.avgHourly ? cur : best),
    validMonths[0]
  );

  const hovered =
    hoveredIdx !== null ? seasonality[hoveredIdx] ?? null : null;

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
          Saisonnalité mensuelle
        </h3>
        <span className="font-mono text-[10px] tabular-nums text-zinc-600">
          {hovered && hovered.validYears > 0
            ? `${MONTH_SHORT_FR[hovered.month - 1]}. : ${formatNumber(hovered.avgHourly)}/h (${hovered.validYears} ans)`
            : `Pic ${MONTH_SHORT_FR[peakMonth.month - 1]}. · Creux ${MONTH_SHORT_FR[lowMonth.month - 1]}.`}
        </span>
      </div>
      <div
        className="mt-1.5 rounded-lg border border-zinc-200 bg-white p-2"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <div className="flex h-14 items-end gap-1">
          {seasonality.map((m, i) => {
            const hasVal = m.validYears > 0;
            const hPct = hasVal
              ? Math.max(10, (m.avgHourly / maxAvg) * 100)
              : 10;
            const isPeak = hasVal && m.month === peakMonth.month;
            const isLow = hasVal && m.avgHourly === minAvg && minAvg < maxAvg;
            return (
              <button
                key={m.month}
                type="button"
                onMouseEnter={() => setHoveredIdx(i)}
                onFocus={() => setHoveredIdx(i)}
                aria-label={`${MONTH_SHORT_FR[m.month - 1]} : ${hasVal ? `${formatNumber(m.avgHourly)} piétons/h sur ${m.validYears} ans` : "Aucune donnée"}`}
                className="group flex h-full flex-1 cursor-crosshair flex-col items-center justify-end focus:outline-none"
              >
                <div
                  className={`w-full rounded-t transition ${
                    !hasVal
                      ? "border border-dashed border-zinc-200 bg-zinc-50"
                      : isPeak
                        ? "bg-teal-600 group-hover:bg-teal-700"
                        : isLow
                          ? "bg-zinc-400 group-hover:bg-zinc-500"
                          : "bg-zinc-700 group-hover:bg-zinc-900"
                  }`}
                  style={{ height: `${hPct}%` }}
                />
              </button>
            );
          })}
        </div>
        <div className="mt-1 grid grid-cols-12 text-center font-mono text-[7.5px] text-zinc-500">
          {MONTH_SHORT_FR.map((lbl) => (
            <span key={lbl} className="truncate">
              {lbl}
            </span>
          ))}
        </div>
        {hemisphere === "south" && (
          <p className="mt-1.5 text-[10px] text-zinc-500">
            Hémisphère Sud : été austral déc.–févr. · hiver juin–août
          </p>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 7. DailySparklineChart (for DataControlPanel)                              */
/* -------------------------------------------------------------------------- */

interface DailySparklineChartProps {
  profile: HourlyProfilePoint[];
  activeHour: number;
  sunriseHour?: number | null;
  sunsetHour?: number | null;
  onSelectHour?: (hour: number) => void;
}

export function DailySparklineChart({
  profile,
  activeHour,
  sunriseHour,
  sunsetHour,
  onSelectHour,
}: DailySparklineChartProps) {
  const gradId = useId();
  const [hoverHour, setHoverHour] = useState<number | null>(null);

  const calc = useMemo(() => {
    if (profile.length === 0) return null;
    const W = 280;
    const H = 54;
    const padX = 4;
    const padT = 6;
    const padB = 6;
    const plotW = W - padX * 2;
    const plotH = H - padT - padB;
    const maxHour = Math.max(1, profile[profile.length - 1].hour);
    const maxVal = Math.max(1, ...profile.map((p) => p.total));

    const xAt = (h: number) => padX + (h / Math.max(1, maxHour)) * plotW;
    const yAt = (v: number) => padT + plotH - (v / maxVal) * plotH;

    const pts = profile.map((p): [number, number] => [xAt(p.hour), yAt(p.total)]);
    const linePath = buildSmoothSvgPath(pts);
    const areaPath =
      pts.length > 1
        ? `${linePath} L ${pts[pts.length - 1][0].toFixed(1)} ${(padT + plotH).toFixed(1)} L ${pts[0][0].toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
        : "";

    return { W, H, padX, padT, plotW, plotH, maxHour, xAt, yAt, linePath, areaPath };
  }, [profile]);

  if (!calc) return null;

  const displayHour = hoverHour ?? activeHour;
  const activePt = profile.find((p) => p.hour === displayHour);
  const clampedActive = profile.find((p) => p.hour === activeHour);

  return (
    <div className="mt-2 rounded-lg border border-zinc-200 bg-zinc-50/70 px-2 py-1.5">
      <div className="mb-0.5 flex items-center justify-between font-mono text-[9.5px] tabular-nums text-zinc-500">
        <span>Courbe du jour</span>
        <span className="font-semibold text-zinc-800">
          {formatHour(displayHour)} · {formatNumber(activePt?.total ?? 0)}/h
        </span>
      </div>
      <svg
        viewBox={`0 0 ${calc.W} ${calc.H}`}
        className="h-12 w-full overflow-visible select-none"
        onMouseLeave={() => setHoverHour(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#18181b" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#18181b" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Nighttime shading bands based on sunrise / sunset */}
        {sunriseHour != null && sunriseHour > 0 && (
          <rect
            x={calc.padX}
            y={calc.padT}
            width={Math.max(
              0,
              calc.xAt(Math.min(sunriseHour, calc.maxHour)) - calc.padX
            )}
            height={calc.plotH}
            fill="#0f172a"
            opacity="0.06"
          />
        )}
        {sunsetHour != null && sunsetHour < calc.maxHour && (
          <rect
            x={calc.xAt(sunsetHour)}
            y={calc.padT}
            width={Math.max(
              0,
              calc.padX + calc.plotW - calc.xAt(sunsetHour)
            )}
            height={calc.plotH}
            fill="#0f172a"
            opacity="0.06"
          />
        )}

        {calc.areaPath && (
          <path d={calc.areaPath} fill={`url(#${gradId})`} />
        )}
        {calc.linePath && (
          <path
            d={calc.linePath}
            fill="none"
            stroke="#27272a"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        )}

        {clampedActive && (
          <g pointerEvents="none">
            <line
              x1={calc.xAt(clampedActive.hour)}
              y1={calc.padT}
              x2={calc.xAt(clampedActive.hour)}
              y2={calc.padT + calc.plotH}
              stroke="#18181b"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
            <circle
              cx={calc.xAt(clampedActive.hour)}
              cy={calc.yAt(clampedActive.total)}
              r="3.4"
              fill="#18181b"
              stroke="#ffffff"
              strokeWidth="1.2"
            />
          </g>
        )}

        {hoverHour !== null && hoverHour !== activeHour && activePt && (
          <circle
            cx={calc.xAt(activePt.hour)}
            cy={calc.yAt(activePt.total)}
            r="2.8"
            fill="#f97316"
            stroke="#ffffff"
            strokeWidth="1"
            pointerEvents="none"
          />
        )}

        {profile.map((p) => {
          const slotW = calc.plotW / Math.max(1, profile.length);
          return (
            <rect
              key={p.hour}
              x={calc.xAt(p.hour) - slotW * 0.5}
              y={0}
              width={slotW}
              height={calc.H}
              fill="transparent"
              className="cursor-pointer"
              onMouseEnter={() => setHoverHour(p.hour)}
              onClick={() => onSelectHour?.(p.hour)}
            />
          );
        })}
      </svg>
    </div>
  );
}
