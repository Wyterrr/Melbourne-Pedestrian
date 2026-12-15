"use client";

import { Moon, Sun, Sunrise, Sunset } from "lucide-react";
import { formatHourDecimalFr, type SolarPosition } from "@/lib/solar";

interface SolarIndicatorProps {
  solar: SolarPosition;
}

export default function SolarIndicator({ solar }: SolarIndicatorProps) {
  const {
    altitudeDeg,
    azimuthDeg,
    compassLabel,
    phase,
    phaseLabel,
    sunColorHex,
    sunriseHourLocal,
    sunsetHourLocal,
    localHourFloat,
  } = solar;

  // Position normalisée sur l'arc diurne [0..1] entre lever et coucher
  let arcRatio = 0.5;
  if (
    sunriseHourLocal !== null &&
    sunsetHourLocal !== null &&
    sunsetHourLocal > sunriseHourLocal
  ) {
    arcRatio = Math.max(
      0,
      Math.min(
        1,
        (localHourFloat - sunriseHourLocal) /
          (sunsetHourLocal - sunriseHourLocal)
      )
    );
  }
  const theta = Math.PI * (1 - arcRatio); // pi (gauche=lever) -> 0 (droite=coucher)
  const dotX = Number((44 + 34 * Math.cos(theta)).toFixed(2));
  const dotY = Number(
    (
      altitudeDeg >= 0
        ? 30 - 24 * Math.sin(theta)
        : Math.min(35, 30 + Math.min(5, Math.abs(altitudeDeg) * 0.2))
    ).toFixed(2)
  );

  return (
    <div
      className="pointer-events-auto flex w-[236px] flex-col gap-1.5 rounded-xl border-2 border-zinc-900/85 bg-white/95 px-3 py-2 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md"
      title={`Position solaire réelle : altitude ${altitudeDeg.toFixed(1)}°, azimut ${Math.round(azimuthDeg)}° (${compassLabel})`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {phase === "night" ? (
            <Moon className="h-3.5 w-3.5 text-slate-600" />
          ) : phase === "golden" ? (
            <Sunrise className="h-3.5 w-3.5 text-amber-500" />
          ) : phase === "twilight" ? (
            <Sunset className="h-3.5 w-3.5 text-orange-600" />
          ) : (
            <Sun
              className="h-3.5 w-3.5 text-amber-500"
              style={{ fill: sunColorHex }}
            />
          )}
          <span className="text-[11px] font-bold text-zinc-900">
            {phaseLabel}
          </span>
        </div>
        <span className="font-mono text-[10px] font-semibold text-zinc-600">
          {altitudeDeg >= 0 ? "+" : ""}
          {Math.round(altitudeDeg)}° · {Math.round(azimuthDeg)}° {compassLabel}
        </span>
      </div>

      {/* Mini arc solaire */}
      <div className="flex items-center justify-between gap-2">
        <svg
          viewBox="0 0 88 38"
          className="h-8 w-[88px] shrink-0 overflow-visible"
          aria-hidden="true"
        >
          {/* Ligne d'horizon */}
          <line
            x1="4"
            y1="30"
            x2="84"
            y2="30"
            stroke="#d4d4d8"
            strokeWidth="1.2"
          />
          {/* Arc du jour */}
          <path
            d="M 10 30 A 34 24 0 0 1 78 30"
            fill="none"
            stroke="#a1a1aa"
            strokeWidth="1.4"
            strokeDasharray="2.5 2.5"
          />
          {/* Position réelle du soleil */}
          <circle
            cx={dotX}
            cy={dotY}
            r={altitudeDeg >= 0 ? 4.2 : 3}
            fill={altitudeDeg >= 0 ? sunColorHex : "#64748b"}
            stroke="#18181b"
            strokeWidth="1.2"
          />
        </svg>

        <div className="flex flex-col items-end font-mono text-[10px] text-zinc-500 leading-tight">
          <span>Lever {formatHourDecimalFr(sunriseHourLocal)}</span>
          <span>Coucher {formatHourDecimalFr(sunsetHourLocal)}</span>
        </div>
      </div>
    </div>
  );
}
