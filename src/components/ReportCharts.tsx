"use client";

import { useId, useMemo, useState } from "react";
import { Table2 } from "lucide-react";
import type {
  ReportCityBenchmarkRow,
  ReportDailyPoint,
  ReportDowPoint,
  ReportHistogramBin,
  ReportHourlyPoint,
  ReportLorenzPoint,
  ReportQuantiles,
  ReportTimeBand,
} from "@/types/report";

const DAY_NAMES_FULL = ["", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString("fr-FR");
}

function formatDecimalFr(n: number, digits = 1): string {
  return n.toFixed(digits).replace(".", ",");
}

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(".0", "")}M`;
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

function buildSmoothPath(pts: Array<[number, number]>): string {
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

/* -------------------------------------------------------------------------- */
/* 1. ParetoLorenzChart                                                       */
/* -------------------------------------------------------------------------- */

interface ParetoLorenzChartProps {
  points: ReportLorenzPoint[];
  gini: number;
  giniQualification?: string;
  top20SharePct: number;
  top5SharePct: number;
}

export function ParetoLorenzChart({
  points,
  gini,
  giniQualification,
  top20SharePct,
  top5SharePct,
}: ParetoLorenzChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  const milestones = useMemo(() => {
    const totalSensors = Math.max(0, points.length - 1);
    if (totalSensors === 0) return [];
    const pickAtPct = (pct: number) => {
      const targetIdx = Math.min(
        totalSensors,
        Math.max(1, Math.round((pct / 100) * totalSensors))
      );
      return points[targetIdx];
    };
    const rows: Array<{
      label: string;
      sensorCount: number;
      sensorPct: number;
      volumePct: number;
    }> = [];
    const top5Pt = points[Math.min(5, totalSensors)];
    if (top5Pt) {
      rows.push({
        label: `Top ${Math.min(5, totalSensors)}`,
        sensorCount: top5Pt.sensorCount,
        sensorPct: top5Pt.sensorPct,
        volumePct: top5Pt.volumePct,
      });
    }
    if (totalSensors > 10) {
      const top10Pt = points[10];
      rows.push({
        label: "Top 10",
        sensorCount: top10Pt.sensorCount,
        sensorPct: top10Pt.sensorPct,
        volumePct: top10Pt.volumePct,
      });
    }
    rows.push({
      label: "Top 20 %",
      sensorCount: Math.max(1, Math.round(0.2 * totalSensors)),
      sensorPct: 20,
      volumePct: top20SharePct,
    });
    const top50Pt = pickAtPct(50);
    if (top50Pt) {
      rows.push({
        label: "Top 50 %",
        sensorCount: top50Pt.sensorCount,
        sensorPct: top50Pt.sensorPct,
        volumePct: top50Pt.volumePct,
      });
    }
    const allPt = points[totalSensors];
    if (allPt) {
      rows.push({
        label: "100 % des actifs",
        sensorCount: allPt.sensorCount,
        sensorPct: 100,
        volumePct: allPt.volumePct,
      });
    }
    return rows;
  }, [points, top20SharePct]);

  const calc = useMemo(() => {
    const W = 360;
    const H = 224;
    const padL = 36;
    const padR = 14;
    const padT = 16;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const xAt = (pct: number) => padL + (pct / 100) * plotW;
    const yAt = (pct: number) => padT + plotH - (pct / 100) * plotH;

    const curvePts = points.map((p): [number, number] => [
      xAt(p.sensorPct),
      yAt(p.volumePct),
    ]);
    const linePath =
      curvePts.length > 0
        ? `M ${curvePts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" L ")}`
        : "";
    // Closed polygon between Pareto curve and equality diagonal (0,100 -> 100,0)
    const giniPoly =
      curvePts.length > 1
        ? `${linePath} L ${xAt(0).toFixed(1)} ${yAt(0).toFixed(1)} Z`
        : "";

    return { W, H, padL, padR, padT, padB, plotW, plotH, xAt, yAt, linePath, giniPoly };
  }, [points]);

  const hovered = hoverIdx !== null ? points[hoverIdx] ?? null : null;

  return (
    <div className="flex flex-col rounded-xl border border-zinc-200 bg-white p-4 shadow-xs">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
            Courbe de Pareto &amp; Concentration (Gini)
          </h3>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            Cumul du flux piéton selon la part des capteurs les plus fréquentés
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-[10.5px] font-bold text-zinc-900 tabular-nums">
            {giniQualification ? `${giniQualification} · ` : ""}Gini{" "}
            {formatDecimalFr(gini, 2)}
          </span>
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            title={showTable ? "Voir le graphique" : "Voir le tableau"}
            aria-pressed={showTable}
            className={`inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border transition ${
              showTable
                ? "border-zinc-900 bg-zinc-900 text-white"
                : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400"
            }`}
          >
            <Table2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-50 px-2.5 py-1.5 font-mono text-[10.5px] tabular-nums text-zinc-700">
        {hovered ? (
          <span>
            Top <strong>{hovered.sensorCount}</strong> capteurs ({hovered.sensorPct.toFixed(0)} %) →{" "}
            <strong className="text-red-700">{formatDecimalFr(hovered.volumePct)} %</strong> du flux total
          </span>
        ) : (
          <span>
            Top 20 % → <strong className="text-red-700">{formatDecimalFr(top20SharePct)} %</strong> du flux · Top 5 →{" "}
            <strong>{formatDecimalFr(top5SharePct)} %</strong>
          </span>
        )}
      </div>

      {showTable ? (
        <div className="mt-2.5 overflow-hidden rounded-lg border border-zinc-200">
          <table className="w-full text-left font-mono text-[11px] tabular-nums">
            <thead className="bg-zinc-50 text-[10px] text-zinc-500 uppercase">
              <tr>
                <th className="px-3 py-1.5">Palier</th>
                <th className="px-3 py-1.5 text-right">Capteurs</th>
                <th className="px-3 py-1.5 text-right">Part du parc</th>
                <th className="px-3 py-1.5 text-right">Part du flux</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {milestones.map((m) => (
                <tr key={m.label}>
                  <td className="px-3 py-1.5 font-sans font-semibold text-zinc-800">
                    {m.label}
                  </td>
                  <td className="px-3 py-1.5 text-right">{m.sensorCount}</td>
                  <td className="px-3 py-1.5 text-right text-zinc-500">
                    {formatDecimalFr(m.sensorPct)} %
                  </td>
                  <td className="px-3 py-1.5 text-right font-bold text-red-700">
                    {formatDecimalFr(m.volumePct)} %
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <svg
            viewBox={`0 0 ${calc.W} ${calc.H}`}
            className="mt-2 w-full overflow-visible select-none"
            onMouseLeave={() => setHoverIdx(null)}
          >
        {/* Grid */}
        {[0, 20, 40, 60, 80, 100].map((pct) => (
          <g key={pct}>
            <line
              x1={calc.padL}
              y1={calc.yAt(pct)}
              x2={calc.W - calc.padR}
              y2={calc.yAt(pct)}
              stroke="#f4f4f5"
              strokeWidth="1"
            />
            <text
              x={calc.padL - 5}
              y={calc.yAt(pct) + 3}
              textAnchor="end"
              className="fill-zinc-400 font-mono text-[8.5px] tabular-nums"
            >
              {pct}%
            </text>
            <text
              x={calc.xAt(pct)}
              y={calc.H - 12}
              textAnchor="middle"
              className="fill-zinc-400 font-mono text-[8.5px] tabular-nums"
            >
              {pct}%
            </text>
          </g>
        ))}

        {/* Gini shaded area */}
        {calc.giniPoly && (
          <path d={calc.giniPoly} fill="#dc2626" opacity="0.11" />
        )}

        {/* Equality diagonal */}
        <line
          x1={calc.xAt(0)}
          y1={calc.yAt(0)}
          x2={calc.xAt(100)}
          y2={calc.yAt(100)}
          stroke="#a1a1aa"
          strokeWidth="1.2"
          strokeDasharray="4 3"
        />
        <text
          x={calc.xAt(54)}
          y={calc.yAt(54) - 5}
          textAnchor="middle"
          transform={`rotate(-30 ${calc.xAt(54).toFixed(1)} ${(calc.yAt(54) - 5).toFixed(1)})`}
          className="fill-zinc-400 text-[8px] font-medium"
        >
          Répartition égale
        </text>

        {/* 20% Pareto guide */}
        <line
          x1={calc.xAt(20)}
          y1={calc.yAt(0)}
          x2={calc.xAt(20)}
          y2={calc.yAt(top20SharePct)}
          stroke="#b91c1c"
          strokeWidth="1"
          strokeDasharray="2.5 2.5"
        />
        <line
          x1={calc.xAt(0)}
          y1={calc.yAt(top20SharePct)}
          x2={calc.xAt(20)}
          y2={calc.yAt(top20SharePct)}
          stroke="#b91c1c"
          strokeWidth="1"
          strokeDasharray="2.5 2.5"
        />

        {/* Pareto curve */}
        {calc.linePath && (
          <path
            d={calc.linePath}
            fill="none"
            stroke="#b91c1c"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
        )}

        <circle
          cx={calc.xAt(20)}
          cy={calc.yAt(top20SharePct)}
          r="3.8"
          fill="#b91c1c"
          stroke="#ffffff"
          strokeWidth="1.4"
        />

        {hovered && (
          <circle
            cx={calc.xAt(hovered.sensorPct)}
            cy={calc.yAt(hovered.volumePct)}
            r="4.2"
            fill="#09090b"
            stroke="#ffffff"
            strokeWidth="1.5"
            pointerEvents="none"
          />
        )}

        {/* Interactive hit areas */}
        {points.map((p, idx) => {
          const w = calc.plotW / Math.max(1, points.length);
          return (
            <rect
              key={`${idx}-${p.sensorCount}`}
              x={calc.xAt(p.sensorPct) - w * 0.5}
              y={calc.padT}
              width={Math.max(4, w)}
              height={calc.plotH}
              fill="transparent"
              className="cursor-crosshair"
              onMouseEnter={() => setHoverIdx(idx)}
              onFocus={() => setHoverIdx(idx)}
              tabIndex={0}
              aria-label={`${p.sensorPct}% des capteurs représentent ${p.volumePct}% du volume`}
            />
          );
        })}

        <text
          x={calc.padL + calc.plotW * 0.5}
          y={calc.H - 1}
          textAnchor="middle"
          className="fill-zinc-500 text-[8.5px] font-medium"
        >
          Part cumulée des capteurs actifs (tri décroissant)
        </text>
      </svg>
        </>
      )}
      <p className="mt-1.5 text-[10.5px] leading-snug text-zinc-500">
        Plus la courbe rouge s&apos;écarte vers le haut de la diagonale grise (où toutes les rues auraient le même trafic), plus les piétons se concentrent sur quelques axes.
      </p>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. CityDiurnalBandChart                                                    */
/* -------------------------------------------------------------------------- */

interface CityDiurnalBandChartProps {
  hourlyProfile: ReportHourlyPoint[];
  hasWeekendData: boolean;
  peakHour: number | null;
}

export function CityDiurnalBandChart({
  hourlyProfile,
  hasWeekendData,
  peakHour,
}: CityDiurnalBandChartProps) {
  const [hoveredHour, setHoveredHour] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  const calc = useMemo(() => {
    const W = 540;
    const H = 220;
    const padL = 40;
    const padR = 14;
    const padT = 14;
    const plotH = 176;
    const plotW = W - padL - padR;

    const maxVal = niceCeil(
      Math.max(
        10,
        ...hourlyProfile.flatMap((p) => [
          p.p75,
          p.avgAll,
          p.weekdayAvg ?? 0,
          p.weekendAvg ?? 0,
        ])
      )
    );
    const xAt = (h: number) => padL + (h / 23) * plotW;
    const yAt = (v: number) => padT + plotH - (v / maxVal) * plotH;

    const avgPts = hourlyProfile.map((p): [number, number] => [xAt(p.hour), yAt(p.avgAll)]);
    const medPts = hourlyProfile.map((p): [number, number] => [xAt(p.hour), yAt(p.p50)]);
    const wdPts = hourlyProfile
      .filter((p) => p.weekdayAvg !== null)
      .map((p): [number, number] => [xAt(p.hour), yAt(p.weekdayAvg as number)]);
    const wePts = hourlyProfile
      .filter((p) => p.weekendAvg !== null)
      .map((p): [number, number] => [xAt(p.hour), yAt(p.weekendAvg as number)]);

    const upperPts = hourlyProfile.map((p): [number, number] => [xAt(p.hour), yAt(p.p75)]);
    const lowerPts = [...hourlyProfile]
      .reverse()
      .map((p): [number, number] => [xAt(p.hour), yAt(p.p25)]);
    const iqrPolygon =
      upperPts.length > 1
        ? `M ${upperPts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" L ")} L ${lowerPts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" L ")} Z`
        : "";

    return {
      W,
      H,
      padL,
      padR,
      padT,
      plotH,
      plotW,
      maxVal,
      xAt,
      yAt,
      avgPath: buildSmoothPath(avgPts),
      medPath: buildSmoothPath(medPts),
      wdPath: wdPts.length > 1 ? buildSmoothPath(wdPts) : "",
      wePath: wePts.length > 1 ? buildSmoothPath(wePts) : "",
      iqrPolygon,
    };
  }, [hourlyProfile]);

  const activePt =
    hoveredHour !== null ? hourlyProfile[hoveredHour] ?? null : null;

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
            Profil horaire 24h &amp; Dispersion inter-capteurs (P25–P75)
          </h3>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            Moyenne, médiane et écart interquartile entre capteurs sur la journée
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowTable((v) => !v)}
          className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
            showTable
              ? "border-zinc-900 bg-zinc-900 text-white"
              : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400"
          }`}
        >
          <Table2 className="h-3.5 w-3.5" />
          {showTable ? "Graphique" : "Tableau"}
        </button>
      </div>

      <div className="mt-2 rounded-lg bg-zinc-50 px-2.5 py-1.5 font-mono text-[10.5px] tabular-nums text-zinc-700">
        {activePt ? (
          <span>
            <strong>{formatHour(activePt.hour)}</strong> · Moy.{" "}
            <strong>{formatNumber(activePt.avgAll)}/h</strong> · Médiane{" "}
            {formatNumber(activePt.p50)}/h (IQR {formatNumber(activePt.p25)}–
            {formatNumber(activePt.p75)})
            {hasWeekendData &&
            activePt.weekdayAvg !== null &&
            activePt.weekendAvg !== null
              ? ` · Sem ${formatNumber(activePt.weekdayAvg)} / WE ${formatNumber(activePt.weekendAvg)}`
              : ""}
          </span>
        ) : (
          <span>
            Survolez une tranche horaire pour lire la moyenne, la médiane et l&apos;écart interquartile P25–P75.
          </span>
        )}
      </div>

      {showTable ? (
        <div className="mt-3 max-h-60 overflow-y-auto rounded-lg border border-zinc-200">
          <table className="w-full text-left font-mono text-[11px] tabular-nums">
            <thead className="sticky top-0 bg-zinc-50 text-zinc-500">
              <tr>
                <th className="px-2.5 py-1.5">Heure</th>
                <th className="px-2.5 py-1.5 text-right">Moyenne</th>
                <th className="px-2.5 py-1.5 text-right">P25</th>
                <th className="px-2.5 py-1.5 text-right">Médiane</th>
                <th className="px-2.5 py-1.5 text-right">P75</th>
                {hasWeekendData && (
                  <>
                    <th className="px-2.5 py-1.5 text-right text-blue-600">Sem.</th>
                    <th className="px-2.5 py-1.5 text-right text-violet-600">WE</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {hourlyProfile.map((p) => (
                <tr key={p.hour} className="border-t border-zinc-100">
                  <td className="px-2.5 py-1 font-semibold">{formatHour(p.hour)}</td>
                  <td className="px-2.5 py-1 text-right font-semibold">{formatNumber(p.avgAll)}</td>
                  <td className="px-2.5 py-1 text-right text-zinc-500">{formatNumber(p.p25)}</td>
                  <td className="px-2.5 py-1 text-right">{formatNumber(p.p50)}</td>
                  <td className="px-2.5 py-1 text-right text-zinc-500">{formatNumber(p.p75)}</td>
                  {hasWeekendData && (
                    <>
                      <td className="px-2.5 py-1 text-right text-blue-600">
                        {p.weekdayAvg !== null ? formatNumber(p.weekdayAvg) : "—"}
                      </td>
                      <td className="px-2.5 py-1 text-right text-violet-600">
                        {p.weekendAvg !== null ? formatNumber(p.weekendAvg) : "—"}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <svg
            viewBox={`0 0 ${calc.W} ${calc.H}`}
            className="mt-2 w-full overflow-visible select-none"
            onMouseLeave={() => setHoveredHour(null)}
          >
            {/* Rush hour shaded strips */}
            <rect
              x={calc.xAt(7)}
              y={calc.padT}
              width={calc.xAt(9) - calc.xAt(7)}
              height={calc.plotH}
              fill="#e0f2fe"
              opacity="0.5"
            />
            <text
              x={(calc.xAt(7) + calc.xAt(9)) * 0.5}
              y={calc.padT + 9}
              textAnchor="middle"
              className="fill-sky-700 text-[7.5px] font-semibold"
            >
              Matin
            </text>
            <rect
              x={calc.xAt(12)}
              y={calc.padT}
              width={calc.xAt(14) - calc.xAt(12)}
              height={calc.plotH}
              fill="#fef3c7"
              opacity="0.5"
            />
            <text
              x={(calc.xAt(12) + calc.xAt(14)) * 0.5}
              y={calc.padT + 9}
              textAnchor="middle"
              className="fill-amber-700 text-[7.5px] font-semibold"
            >
              Midi
            </text>
            <rect
              x={calc.xAt(17)}
              y={calc.padT}
              width={calc.xAt(19) - calc.xAt(17)}
              height={calc.plotH}
              fill="#ffedd5"
              opacity="0.5"
            />
            <text
              x={(calc.xAt(17) + calc.xAt(19)) * 0.5}
              y={calc.padT + 9}
              textAnchor="middle"
              className="fill-orange-700 text-[7.5px] font-semibold"
            >
              Soir
            </text>

            {/* Y Grid */}
            {[0, 0.25, 0.5, 0.75, 1].map((f) => {
              const v = calc.maxVal * f;
              const y = calc.padT + calc.plotH * (1 - f);
              return (
                <g key={f}>
                  <line
                    x1={calc.padL}
                    y1={y}
                    x2={calc.W - calc.padR}
                    y2={y}
                    stroke="#e4e4e7"
                    strokeWidth="0.9"
                  />
                  <text
                    x={calc.padL - 6}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-zinc-400 font-mono text-[9px] tabular-nums"
                  >
                    {formatCompact(v)}
                  </text>
                </g>
              );
            })}

            {/* P25-P75 band */}
            {calc.iqrPolygon && (
              <path d={calc.iqrPolygon} fill="#18181b" opacity="0.1" />
            )}

            {/* Curves */}
            {calc.medPath && (
              <path
                d={calc.medPath}
                fill="none"
                stroke="#64748b"
                strokeWidth="1.4"
                strokeDasharray="4 3"
              />
            )}
            {hasWeekendData && calc.wdPath && (
              <path d={calc.wdPath} fill="none" stroke="#2563eb" strokeWidth="1.6" />
            )}
            {hasWeekendData && calc.wePath && (
              <path d={calc.wePath} fill="none" stroke="#7c3aed" strokeWidth="1.6" />
            )}
            {calc.avgPath && (
              <path d={calc.avgPath} fill="none" stroke="#09090b" strokeWidth="2.3" />
            )}

            {peakHour !== null && hourlyProfile[peakHour] && (
              <g pointerEvents="none">
                <circle
                  cx={calc.xAt(peakHour)}
                  cy={calc.yAt(hourlyProfile[peakHour].avgAll)}
                  r="4"
                  fill="#dc2626"
                  stroke="#ffffff"
                  strokeWidth="1.5"
                />
                <text
                  x={calc.xAt(peakHour) + (peakHour >= 16 ? -7 : 7)}
                  y={Math.max(
                    calc.padT + 20,
                    calc.yAt(hourlyProfile[peakHour].avgAll) - 6
                  )}
                  textAnchor={peakHour >= 16 ? "end" : "start"}
                  className="fill-red-700 font-mono text-[8.5px] font-bold tabular-nums"
                >
                  Pic {peakHour}h · {formatCompact(hourlyProfile[peakHour].avgAll)}/h
                </text>
              </g>
            )}

            {hoveredHour !== null && hourlyProfile[hoveredHour] && (
              <g pointerEvents="none">
                <line
                  x1={calc.xAt(hoveredHour)}
                  y1={calc.padT}
                  x2={calc.xAt(hoveredHour)}
                  y2={calc.padT + calc.plotH}
                  stroke="#71717a"
                  strokeWidth="1"
                  strokeDasharray="2 2"
                />
                <circle
                  cx={calc.xAt(hoveredHour)}
                  cy={calc.yAt(hourlyProfile[hoveredHour].avgAll)}
                  r="4"
                  fill="#09090b"
                  stroke="#ffffff"
                  strokeWidth="1.5"
                />
              </g>
            )}

            {hourlyProfile.map((p) => {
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
                  aria-label={`${formatHour(p.hour)} : moyenne ${formatNumber(p.avgAll)}/h, médiane ${formatNumber(p.p50)}/h`}
                />
              );
            })}

            {[0, 3, 6, 9, 12, 15, 18, 21, 23].map((h) => (
              <text
                key={h}
                x={calc.xAt(h)}
                y={calc.H - 6}
                textAnchor={h === 0 ? "start" : h === 23 ? "end" : "middle"}
                className="fill-zinc-400 font-mono text-[9px] tabular-nums"
              >
                {String(h).padStart(2, "0")}h
              </text>
            ))}
          </svg>
          <div className="mt-2 flex flex-wrap items-center gap-4 text-[10.5px] text-zinc-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3.5 bg-zinc-950" />
              Moyenne réseau
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3.5 border-b-2 border-dashed border-slate-500" />
              Rue typique (médiane)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-3.5 rounded-xs bg-zinc-900/15" />
              50 % des capteurs (P25–P75)
            </span>
            {hasWeekendData && (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 bg-blue-600" />
                  Semaine
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 bg-violet-600" />
                  Week-end
                </span>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. TimeBandBreakdownBar                                                    */
/* -------------------------------------------------------------------------- */

const BAND_COLORS: Record<string, string> = {
  night_deep: "#334155",
  night_early: "#334155",
  morning_rush: "#0284c7",
  late_morning: "#0d9488",
  lunch: "#f59e0b",
  afternoon: "#f97316",
  evening_rush: "#dc2626",
  evening_night: "#6d28d9",
};

export function TimeBandBreakdownBar({ bands }: { bands: ReportTimeBand[] }) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const hoveredBand = hoveredId
    ? bands.find((b) => b.id === hoveredId) ?? null
    : null;

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
          Ventilation du trafic par tranche horaire
        </h3>
        <span className="font-mono text-[10.5px] tabular-nums text-zinc-600">
          {hoveredBand
            ? `${hoveredBand.label} (${hoveredBand.hoursLabel}) : ${formatDecimalFr(hoveredBand.sharePct)} % · ${formatNumber(hoveredBand.avgHourly)}/h`
            : "100 % du volume journalier moyen"}
        </span>
      </div>

      {/* Stacked bar */}
      <div
        className="mt-3 flex h-7 w-full overflow-hidden rounded-lg border border-black/5"
        onMouseLeave={() => setHoveredId(null)}
      >
        {bands.map((b) => (
          <div
            key={b.id}
            onMouseEnter={() => setHoveredId(b.id)}
            style={{
              width: `${Math.max(1.5, b.sharePct)}%`,
              backgroundColor: BAND_COLORS[b.id] ?? "#52525b",
              opacity: hoveredId && hoveredId !== b.id ? 0.45 : 1,
            }}
            className="flex h-full cursor-pointer items-center justify-center font-mono text-[9.5px] font-bold text-white transition-opacity"
            title={`${b.label} (${b.hoursLabel}) : ${b.sharePct}% (${formatNumber(b.avgHourly)}/h)`}
          >
            {b.sharePct >= 8 ? `${Math.round(b.sharePct)}%` : ""}
          </div>
        ))}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        {bands.map((b) => (
          <div
            key={b.id}
            onMouseEnter={() => setHoveredId(b.id)}
            onMouseLeave={() => setHoveredId(null)}
            className={`rounded-lg border px-2 py-1.5 transition ${
              hoveredId === b.id
                ? "border-zinc-900 bg-zinc-50"
                : "border-zinc-200 bg-white"
            }`}
          >
            <div className="flex items-center gap-1.5">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: BAND_COLORS[b.id] ?? "#52525b" }}
              />
              <span className="truncate text-[10.5px] font-semibold text-zinc-800">
                {b.label}
              </span>
            </div>
            <div className="mt-0.5 flex items-baseline justify-between font-mono text-[10px] tabular-nums">
              <span className="font-bold text-zinc-900">{b.sharePct.toFixed(1)}%</span>
              <span className="text-zinc-500">{formatNumber(b.avgHourly)}/h</span>
            </div>
            <div className="font-mono text-[9px] text-zinc-400">{b.hoursLabel}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. DowProfileChart                                                         */
/* -------------------------------------------------------------------------- */

export function DowProfileChart({ dow }: { dow: ReportDowPoint[] }) {
  const hatchId = useId();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const maxDaily = Math.max(
    1,
    ...dow.map((d) => d.avgDailyPerSensor ?? 0)
  );
  const observedDays = dow.filter(
    (d) => d.observed && d.avgDailyPerSensor !== null
  );
  const obsAvg =
    observedDays.length >= 2
      ? observedDays.reduce((a, b) => a + (b.avgDailyPerSensor ?? 0), 0) /
        observedDays.length
      : null;
  const peakDow = observedDays.reduce<ReportDowPoint | null>(
    (best, cur) =>
      !best || (cur.avgDailyPerSensor ?? 0) > (best.avgDailyPerSensor ?? 0)
        ? cur
        : best,
    null
  );
  const unobservedCount = dow.filter((d) => !d.observed).length;
  const hovered = hoveredIdx !== null ? dow[hoveredIdx] ?? null : null;
  const avgY = obsAvg !== null ? 14 + 92 - (obsAvg / maxDaily) * 92 : null;

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-xs">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
            Profil par jour de la semaine
          </h3>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            Volume journalier moyen / capteur (
            {unobservedCount > 0
              ? `${7 - unobservedCount} j observés`
              : "semaine complète"}
            {peakDow ? ` · pic : ${peakDow.label}` : ""})
          </p>
        </div>
        <span className="font-mono text-[10.5px] tabular-nums text-zinc-600">
          {hovered
            ? hovered.observed && hovered.avgDailyPerSensor !== null
              ? `${hovered.label} : ${formatNumber(hovered.avgDailyPerSensor)} pass./j (${formatNumber(hovered.sensorDays)} journées mesurées)`
              : `${hovered.label} : non mesuré`
            : obsAvg !== null
              ? `Moy. ${formatCompact(obsAvg)}/j`
              : "Passages / jour / capteur"}
        </span>
      </div>

      <svg
        viewBox="0 0 340 132"
        className="mt-2 w-full overflow-visible select-none"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <defs>
          <pattern
            id={hatchId}
            width="5"
            height="5"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line x1="0" y1="0" x2="0" y2="5" stroke="#d4d4d8" strokeWidth="1.5" />
          </pattern>
        </defs>

        {avgY !== null && obsAvg !== null && (
          <g pointerEvents="none">
            <line
              x1={32}
              y1={avgY}
              x2={332}
              y2={avgY}
              stroke="#94a3b8"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <text
              x={28}
              y={avgY + 3}
              textAnchor="end"
              className="fill-slate-500 font-mono text-[7.5px]"
            >
              Moy.
            </text>
          </g>
        )}

        {dow.map((d, i) => {
          const padL = 36;
          const plotW = 294;
          const plotH = 92;
          const slotW = plotW / 7;
          const barW = slotW * 0.62;
          const x = padL + (i + 0.5) * slotW - barW * 0.5;
          const h =
            d.observed && d.avgDailyPerSensor !== null
              ? Math.max(4, (d.avgDailyPerSensor / maxDaily) * plotH)
              : plotH * 0.28;
          const y = 14 + plotH - h;
          const isWeekend = d.isodow >= 6;
          const isPeak = peakDow !== null && d.isodow === peakDow.isodow;
          const isHov = hoveredIdx === i;

          return (
            <g
              key={d.isodow}
              className="cursor-pointer"
              onMouseEnter={() => setHoveredIdx(i)}
              onFocus={() => setHoveredIdx(i)}
              tabIndex={0}
              aria-label={
                d.observed && d.avgDailyPerSensor !== null
                  ? `${DAY_NAMES_FULL[d.isodow]} : ${formatNumber(d.avgDailyPerSensor)} passages par jour`
                  : `${DAY_NAMES_FULL[d.isodow]} : non observé`
              }
            >
              {d.observed ? (
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={h}
                  rx="3"
                  fill={
                    isHov
                      ? "#09090b"
                      : isPeak
                        ? "#0f766e"
                        : isWeekend
                          ? "#7c3aed"
                          : "#2563eb"
                  }
                />
              ) : (
                <>
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={h}
                    rx="3"
                    fill={`url(#${hatchId})`}
                    stroke="#d4d4d8"
                    strokeDasharray="2 2"
                  />
                  <text
                    x={x + barW * 0.5}
                    y={y - 4}
                    textAnchor="middle"
                    className="fill-zinc-400 font-mono text-[8px]"
                  >
                    —
                  </text>
                </>
              )}
              {d.observed && d.avgDailyPerSensor !== null && (
                <text
                  x={x + barW * 0.5}
                  y={y - 4}
                  textAnchor="middle"
                  className="fill-zinc-600 font-mono text-[8px] font-semibold tabular-nums"
                >
                  {formatCompact(d.avgDailyPerSensor)}
                </text>
              )}
              <text
                x={x + barW * 0.5}
                y={124}
                textAnchor="middle"
                className={`font-mono text-[9.5px] font-semibold ${
                  d.observed ? "fill-zinc-700" : "fill-zinc-400"
                }`}
              >
                {d.label}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[10px] text-zinc-500">
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2.5 rounded-xs bg-blue-600" />
          Semaine
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2.5 rounded-xs bg-violet-600" />
          Week-end
        </span>
        {peakDow && (
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2.5 rounded-xs bg-teal-700" />
            Pic ({peakDow.label})
          </span>
        )}
        {unobservedCount > 0 && (
          <span className="inline-flex items-center gap-1">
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
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. DistributionHistogramChart                                              */
/* -------------------------------------------------------------------------- */

interface DistributionHistogramChartProps {
  bins: ReportHistogramBin[];
  quantiles: ReportQuantiles;
}

export function DistributionHistogramChart({
  bins,
  quantiles,
}: DistributionHistogramChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const maxCount = Math.max(1, ...bins.map((b) => b.count));
  const maxBinVal = Math.max(1, bins[bins.length - 1]?.max ?? quantiles.max ?? 1);
  const hovered = hoveredIdx !== null ? bins[hoveredIdx] ?? null : null;

  const W = 380;
  const H = 166;
  const padL = 28;
  const padR = 12;
  const padT = 24;
  const plotH = 100;
  const plotW = W - padL - padR;

  const xForValue = (v: number) =>
    padL + Math.max(0, Math.min(1, v / maxBinVal)) * plotW;

  const rawMarkers = [
    { label: "Méd", val: quantiles.median, color: "#0d9488" },
    { label: "Moy", val: quantiles.mean, color: "#2563eb" },
    { label: "P90", val: quantiles.p90, color: "#dc2626" },
  ];
  const markerPositions: Array<{ label: string; color: string; mx: number; labelY: number }> = [];
  for (const m of rawMarkers) {
    const mx = xForValue(m.val);
    const hasCollision = markerPositions.some((prev) => Math.abs(prev.mx - mx) < 26);
    markerPositions.push({
      label: m.label,
      color: m.color,
      mx,
      labelY: hasCollision ? padT - 13 : padT - 4,
    });
  }

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-xs">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
            Distribution des capteurs par volume horaire
          </h3>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            {quantiles.skewnessRatio >= 1.25
              ? `Moyenne ×${quantiles.skewnessRatio.toFixed(2)} au-dessus de la médiane : quelques grands axes tirent la moyenne vers le haut`
              : "Répartition assez homogène autour de la moyenne"}
          </p>
        </div>
        <span className="font-mono text-[10.5px] tabular-nums text-zinc-600">
          {hovered
            ? `${hovered.label}/h : ${hovered.count} capteur${hovered.count > 1 ? "s" : ""}`
            : `Méd. ${formatNumber(quantiles.median)} · Moy. ${formatNumber(quantiles.mean)}`}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="mt-2 w-full overflow-visible select-none"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {[0, 0.5, 1].map((f) => {
          const y = padT + plotH * (1 - f);
          return (
            <g key={f}>
              <line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke="#f4f4f5"
                strokeWidth="1"
              />
              <text
                x={padL - 4}
                y={y + 3}
                textAnchor="end"
                className="fill-zinc-400 font-mono text-[8.5px] tabular-nums"
              >
                {Math.round(maxCount * f)}
              </text>
            </g>
          );
        })}

        {bins.map((b, i) => {
          const slotW = plotW / Math.max(1, bins.length);
          const barW = slotW * 0.8;
          const x = padL + i * slotW + (slotW - barW) * 0.5;
          const h = b.count > 0 ? Math.max(3, (b.count / maxCount) * plotH) : 0;
          const y = padT + plotH - h;
          const isHov = hoveredIdx === i;
          return (
            <g
              key={b.label}
              className="cursor-pointer"
              onMouseEnter={() => setHoveredIdx(i)}
              onFocus={() => setHoveredIdx(i)}
              tabIndex={0}
              aria-label={`Tranche ${b.label} piétons/h : ${b.count} capteurs`}
            >
              <rect
                x={padL + i * slotW}
                y={padT}
                width={slotW}
                height={plotH}
                fill="transparent"
              />
              <rect
                x={x}
                y={y}
                width={barW}
                height={h}
                rx="2"
                fill={isHov ? "#09090b" : "#52525b"}
              />
              {b.count > 0 && (
                <text
                  x={x + barW * 0.5}
                  y={y - 3}
                  textAnchor="middle"
                  className="fill-zinc-600 font-mono text-[8px] font-semibold tabular-nums"
                >
                  {b.count}
                </text>
              )}
              <text
                x={x + barW * 0.5}
                y={H - 18}
                textAnchor="middle"
                className="fill-zinc-400 font-mono text-[7.5px] tabular-nums"
              >
                {formatCompact(b.min)}
              </text>
            </g>
          );
        })}

        {/* Vertical Median, Mean, P90 markers */}
        {markerPositions.map((m) => (
          <g key={m.label} pointerEvents="none">
            <line
              x1={m.mx}
              y1={padT - 2}
              x2={m.mx}
              y2={padT + plotH}
              stroke={m.color}
              strokeWidth="1.3"
              strokeDasharray="3 2"
            />
            <text
              x={m.mx}
              y={m.labelY}
              textAnchor="middle"
              style={{ fill: m.color }}
              className="font-mono text-[8px] font-bold"
            >
              {m.label}
            </text>
          </g>
        ))}

        <text
          x={padL + plotW * 0.5}
          y={H - 2}
          textAnchor="middle"
          className="fill-zinc-500 text-[8px] font-medium"
        >
          Piétons / heure en moyenne par capteur
        </text>
      </svg>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 6. RecentDailyChart                                                        */
/* -------------------------------------------------------------------------- */

export function RecentDailyChart({ days }: { days: ReportDailyPoint[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  if (days.length === 0) return null;

  const maxVol = Math.max(1, ...days.map((d) => d.totalVolume));
  const hovered = hoveredIdx !== null ? days[hoveredIdx] ?? null : null;

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-xs">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
            Chronologie journalière observée ({days.length} derniers jours)
          </h3>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            Volume total réseau par journée calendaire valide
          </p>
        </div>
        <span className="font-mono text-[10.5px] tabular-nums text-zinc-600">
          {hovered
            ? hovered.isIncomplete
              ? `${DAY_NAMES_FULL[hovered.isodow]} ${hovered.date} : journée incomplète (< 20 h publiées, exclue des moyennes)`
              : `${DAY_NAMES_FULL[hovered.isodow]} ${hovered.date} : ${formatNumber(hovered.totalVolume)} pass. (${hovered.activeSensors} capt.)`
            : "Survolez un jour"}
        </span>
      </div>

      <div
        className="mt-3 flex h-28 items-end gap-1.5"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {days.map((d, i) => {
          const pct = Math.max(6, (d.totalVolume / maxVol) * 100);
          return (
            <button
              key={d.date}
              type="button"
              onMouseEnter={() => setHoveredIdx(i)}
              onFocus={() => setHoveredIdx(i)}
              className="group flex h-full flex-1 cursor-pointer flex-col items-center justify-end gap-1 focus:outline-none"
            >
              <span
                className={`font-mono text-[8.5px] font-semibold tabular-nums ${
                  d.isIncomplete ? "text-amber-700" : "text-zinc-500"
                }`}
              >
                {d.isIncomplete ? "Incomplet" : formatCompact(d.totalVolume)}
              </span>
              {d.isIncomplete ? (
                <div
                  className="w-full rounded-t border border-dashed border-zinc-400 transition group-hover:border-zinc-800"
                  style={{
                    height: "24%",
                    backgroundImage:
                      "repeating-linear-gradient(45deg, #f4f4f5, #f4f4f5 3px, #e4e4e7 3px, #e4e4e7 6px)",
                  }}
                />
              ) : (
                <div
                  className={`w-full rounded-t transition ${
                    d.isodow >= 6
                      ? "bg-violet-500 group-hover:bg-violet-700"
                      : "bg-zinc-800 group-hover:bg-orange-600"
                  }`}
                  style={{ height: `${pct}%` }}
                />
              )}
              <span className="font-mono text-[8.5px] text-zinc-500 tabular-nums">
                {DAY_NAMES_FULL[d.isodow]} {d.date.slice(8, 10)}/{d.date.slice(5, 7)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 7. CrossCityComparisonChart                                                */
/* -------------------------------------------------------------------------- */

export function CrossCityComparisonChart({
  rows,
  activeCity,
}: {
  rows: ReportCityBenchmarkRow[];
  activeCity: string;
}) {
  const maxMean = Math.max(1, ...rows.map((r) => Math.max(r.avgHourly, r.medianHourly)));

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold tracking-wide text-zinc-800 uppercase">
          Intensité moyenne vs médiane par ville
        </h3>
        <div className="flex items-center gap-3 text-[10px] text-zinc-500">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2.5 rounded-xs bg-zinc-900" />
            Moyenne/h
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2.5 rounded-xs bg-teal-600" />
            Médiane/h
          </span>
        </div>
      </div>

      <div className="mt-3 space-y-3">
        {rows.map((r) => {
          const isCurrent = r.cityId === activeCity;
          return (
            <div key={r.cityId} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-zinc-900">{r.name}</span>
                  {isCurrent && (
                    <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[9px] font-bold text-white uppercase">
                      Rapport actif
                    </span>
                  )}
                  <span className="text-[10.5px] text-zinc-500">
                    {r.activeSensors}/{r.installedSensors} actifs · Gini{" "}
                    <span className="font-mono">{r.gini.toFixed(2)}</span>
                  </span>
                </div>
                <span className="font-mono text-[11px] font-semibold text-zinc-700 tabular-nums">
                  {formatNumber(r.avgHourly)} / {formatNumber(r.medianHourly)} /h
                </span>
              </div>
              <div className="space-y-1">
                <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-100">
                  <div
                    className="h-full rounded-full bg-zinc-900"
                    style={{ width: `${(r.avgHourly / maxMean) * 100}%` }}
                  />
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-100">
                  <div
                    className="h-full rounded-full bg-teal-600"
                    style={{ width: `${(r.medianHourly / maxMean) * 100}%` }}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <p className="mt-3 border-t border-zinc-100 pt-2 text-[10.5px] leading-snug text-zinc-500">
        Note : ces moyennes brutes dépendent des rues équipées (hyper-centre vs périphérie) et des dates disponibles dans chaque ville.
      </p>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 8. SensorMiniCompareChart                                                  */
/* -------------------------------------------------------------------------- */

interface SensorMiniCompareChartProps {
  primaryLabel: string;
  primaryHourly: number[];
  baselineLabel: string;
  baselineHourly: number[];
  isCityBaseline: boolean;
}

export function SensorMiniCompareChart({
  primaryLabel,
  primaryHourly,
  baselineLabel,
  baselineHourly,
  isCityBaseline,
}: SensorMiniCompareChartProps) {
  const [hoverHour, setHoverHour] = useState<number | null>(null);

  const calc = useMemo(() => {
    const W = 360;
    const H = 116;
    const padL = 32;
    const padR = 10;
    const padT = 10;
    const plotH = 82;
    const plotW = W - padL - padR;

    const maxVal = niceCeil(
      Math.max(10, ...primaryHourly, ...baselineHourly)
    );
    const xAt = (h: number) => padL + (h / 23) * plotW;
    const yAt = (v: number) => padT + plotH - (v / maxVal) * plotH;

    const primPts = Array.from({ length: 24 }, (_, h): [number, number] => [
      xAt(h),
      yAt(primaryHourly[h] ?? 0),
    ]);
    const basePts = Array.from({ length: 24 }, (_, h): [number, number] => [
      xAt(h),
      yAt(baselineHourly[h] ?? 0),
    ]);
    const primPath = buildSmoothPath(primPts);
    const primArea =
      primPts.length > 1
        ? `${primPath} L ${primPts[23][0].toFixed(1)} ${(padT + plotH).toFixed(1)} L ${primPts[0][0].toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
        : "";
    const basePath = buildSmoothPath(basePts);

    return { W, H, padL, padR, padT, plotH, plotW, maxVal, xAt, yAt, primPath, primArea, basePath };
  }, [primaryHourly, baselineHourly]);

  const activeHour = hoverHour;
  const pVal = activeHour !== null ? primaryHourly[activeHour] ?? 0 : null;
  const bVal = activeHour !== null ? baselineHourly[activeHour] ?? 0 : null;
  const diffPct =
    pVal !== null && bVal !== null && bVal > 0
      ? Math.round(((pVal - bVal) / bVal) * 100)
      : null;

  return (
    <div className="mt-3 rounded-lg border border-zinc-200 bg-zinc-50/60 p-2.5">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-zinc-600 tabular-nums">
        {activeHour !== null && pVal !== null && bVal !== null ? (
          <span>
            <strong>{formatHour(activeHour)}</strong> · Rue :{" "}
            <strong className="text-red-700">{formatNumber(pVal)}/h</strong> vs{" "}
            {formatNumber(bVal)}/h
            {diffPct !== null
              ? ` (${diffPct > 0 ? "+" : ""}${diffPct} %)`
              : ""}
          </span>
        ) : (
          <span>Survolez une heure pour comparer les profils 24h</span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${calc.W} ${calc.H}`}
        className="w-full overflow-visible select-none"
        onMouseLeave={() => setHoverHour(null)}
      >
        {[0, 0.5, 1].map((f) => {
          const y = calc.padT + calc.plotH * (1 - f);
          return (
            <g key={f}>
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
                className="fill-zinc-400 font-mono text-[8px] tabular-nums"
              >
                {formatCompact(calc.maxVal * f)}
              </text>
            </g>
          );
        })}

        {calc.primArea && (
          <path d={calc.primArea} fill="#b91c1c" opacity="0.09" />
        )}
        <path
          d={calc.basePath}
          fill="none"
          stroke={isCityBaseline ? "#64748b" : "#2563eb"}
          strokeWidth="1.5"
          strokeDasharray={isCityBaseline ? "4 3" : undefined}
        />
        <path
          d={calc.primPath}
          fill="none"
          stroke="#b91c1c"
          strokeWidth="2"
        />

        {activeHour !== null && (
          <g pointerEvents="none">
            <line
              x1={calc.xAt(activeHour)}
              y1={calc.padT}
              x2={calc.xAt(activeHour)}
              y2={calc.padT + calc.plotH}
              stroke="#71717a"
              strokeWidth="0.9"
              strokeDasharray="2 2"
            />
            <circle
              cx={calc.xAt(activeHour)}
              cy={calc.yAt(baselineHourly[activeHour] ?? 0)}
              r="3"
              fill={isCityBaseline ? "#64748b" : "#2563eb"}
              stroke="#ffffff"
              strokeWidth="1"
            />
            <circle
              cx={calc.xAt(activeHour)}
              cy={calc.yAt(primaryHourly[activeHour] ?? 0)}
              r="3.5"
              fill="#b91c1c"
              stroke="#ffffff"
              strokeWidth="1.2"
            />
          </g>
        )}

        {Array.from({ length: 24 }, (_, h) => {
          const colW = calc.plotW / 24;
          return (
            <rect
              key={h}
              x={calc.xAt(h) - colW * 0.5}
              y={calc.padT}
              width={colW}
              height={calc.plotH}
              fill="transparent"
              className="cursor-crosshair"
              onMouseEnter={() => setHoverHour(h)}
              onFocus={() => setHoverHour(h)}
              tabIndex={0}
              aria-label={`${formatHour(h)} : ${primaryLabel} ${formatNumber(primaryHourly[h] ?? 0)}/h vs ${baselineLabel} ${formatNumber(baselineHourly[h] ?? 0)}/h`}
            />
          );
        })}

        {[0, 6, 12, 18, 23].map((h) => (
          <text
            key={h}
            x={calc.xAt(h)}
            y={calc.H - 4}
            textAnchor={h === 0 ? "start" : h === 23 ? "end" : "middle"}
            className="fill-zinc-400 font-mono text-[8px] tabular-nums"
          >
            {String(h).padStart(2, "0")}h
          </text>
        ))}
      </svg>

      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[10px] text-zinc-600">
        <span className="inline-flex max-w-[160px] items-center gap-1.5 truncate">
          <span className="h-0.5 w-3 shrink-0 bg-red-700" />
          <span className="truncate font-semibold">{primaryLabel}</span>
        </span>
        <span className="inline-flex max-w-[160px] items-center gap-1.5 truncate">
          <span
            className={`h-0.5 w-3 shrink-0 ${
              isCityBaseline
                ? "border-b-2 border-dashed border-slate-500"
                : "bg-blue-600"
            }`}
          />
          <span className="truncate">{baselineLabel}</span>
        </span>
      </div>
    </div>
  );
}
