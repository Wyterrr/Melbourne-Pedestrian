"use client";

import { Box, Check, Flame, Footprints, Radio } from "lucide-react";
import type { ActiveModes, VisualizationMode } from "@/types/pedestrian";

interface OptionsPanelProps {
  is3DEnabled: boolean;
  onToggle3D: () => void;
  activeModes: ActiveModes;
  onToggleMode: (mode: VisualizationMode) => void;
  peopleDensityPercent: number;
  onPeopleDensityChange: (percent: number) => void;
  totalCount: number;
}

const VIZ_OPTIONS: {
  id: VisualizationMode;
  label: string;
  description: string;
  Icon: typeof Radio;
  activeClass: string;
  iconInactiveClass: string;
  checkActiveClass: string;
}[] = [
  {
    id: "sensors",
    label: "Par capteurs",
    description: "Anneaux interactifs au clic",
    Icon: Radio,
    activeClass: "border-sky-600 bg-sky-600 text-white shadow-xs",
    iconInactiveClass: "text-sky-600",
    checkActiveClass: "border-white bg-white text-sky-700",
  },
  {
    id: "heatmap",
    label: "Heatmap rues",
    description: "Nuances de gris sur les axes",
    Icon: Flame,
    activeClass: "border-slate-800 bg-slate-800 text-white shadow-xs",
    iconInactiveClass: "text-amber-600",
    checkActiveClass: "border-white bg-white text-slate-800",
  },
  {
    id: "people",
    label: "Par personnes",
    description: "Stickmen animés (1:1 par défaut)",
    Icon: Footprints,
    activeClass: "border-teal-600 bg-teal-600 text-white shadow-xs",
    iconInactiveClass: "text-teal-600",
    checkActiveClass: "border-white bg-white text-teal-700",
  },
];

const DENSITY_PRESETS = [10, 25, 50, 100];

export default function OptionsPanel({
  is3DEnabled,
  onToggle3D,
  activeModes,
  onToggleMode,
  peopleDensityPercent,
  onPeopleDensityChange,
  totalCount,
}: OptionsPanelProps) {
  const renderedPeople = Math.round(totalCount * (peopleDensityPercent / 100));

  return (
    <section className="pointer-events-auto absolute top-4 right-4 z-10 w-[275px] rounded-2xl border border-slate-300/90 bg-white/94 p-3.5 shadow-[0_10px_28px_rgba(15,23,42,0.09)] backdrop-blur-md">
      <div className="flex items-center justify-between border-b border-slate-200 pb-2">
        <h2 className="text-xs font-bold tracking-wider text-slate-900 uppercase">
          Options
        </h2>
        <span
          className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
            is3DEnabled
              ? "bg-teal-50 text-teal-700"
              : "bg-slate-100 text-slate-500"
          }`}
        >
          {is3DEnabled ? "3D ON" : "2D"}
        </span>
      </div>

      {/* 3D Toggle */}
      <div className="mt-2.5 flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
          <Box className="h-3.5 w-3.5 text-teal-600" />
          <span>Affichage 3D</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={is3DEnabled}
          aria-label="Activer ou désactiver la 3D"
          onClick={onToggle3D}
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
            is3DEnabled
              ? "border-teal-600 bg-teal-600"
              : "border-slate-300 bg-slate-200"
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
              is3DEnabled ? "translate-x-4" : "translate-x-0.5"
            }`}
          />
        </button>
      </div>

      {/* Stackable Modeling Methods */}
      <div className="mt-3 border-t border-slate-200 pt-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <p className="text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
            Modélisation (cumulable)
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          {VIZ_OPTIONS.map(
            ({
              id,
              label,
              description,
              Icon,
              activeClass,
              iconInactiveClass,
              checkActiveClass,
            }) => {
              const active = activeModes[id];
              return (
                <button
                  key={id}
                  type="button"
                  role="checkbox"
                  aria-checked={active}
                  onClick={() => onToggleMode(id)}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left transition cursor-pointer ${
                    active
                      ? activeClass
                      : "border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Icon
                      className={`h-3.5 w-3.5 shrink-0 ${
                        active ? "text-white" : iconInactiveClass
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold leading-tight">
                        {label}
                      </div>
                      <div
                        className={`truncate text-[10px] leading-tight ${
                          active ? "text-white/85" : "text-slate-500"
                        }`}
                      >
                        {description}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                      active
                        ? checkActiveClass
                        : "border-slate-300 bg-white text-transparent"
                    }`}
                  >
                    <Check className="h-3 w-3 stroke-[3]" />
                  </span>
                </button>
              );
            }
          )}
        </div>
      </div>

      {/* Stickmen Performance / Density Scale */}
      {activeModes.people && (
        <div className="mt-3 border-t border-slate-200 pt-2.5">
          <div className="flex items-baseline justify-between">
            <span className="text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
              Densité stickmen
            </span>
            <span className="font-mono text-[11px] font-bold text-teal-700">
              {peopleDensityPercent === 100
                ? "100% (1:1)"
                : `${peopleDensityPercent}%`}
            </span>
          </div>

          <input
            type="range"
            min={5}
            max={100}
            step={5}
            value={peopleDensityPercent}
            onChange={(e) => onPeopleDensityChange(Number(e.target.value))}
            aria-label="Densité des stickmen pour la performance"
            className="mono-slider mt-2 w-full"
          />

          <div className="mt-1.5 grid grid-cols-4 gap-1">
            {DENSITY_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onPeopleDensityChange(preset)}
                className={`rounded-md px-1 py-0.5 font-mono text-[10px] font-semibold transition cursor-pointer ${
                  peopleDensityPercent === preset
                    ? "bg-teal-600 text-white shadow-xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900"
                }`}
              >
                {preset === 100 ? "1:1" : `${preset}%`}
              </button>
            ))}
          </div>

          <p className="mt-1.5 font-mono text-[10px] text-slate-500">
            {renderedPeople.toLocaleString("fr-FR")} /{" "}
            {totalCount.toLocaleString("fr-FR")} piétons affichés
          </p>
        </div>
      )}
    </section>
  );
}
