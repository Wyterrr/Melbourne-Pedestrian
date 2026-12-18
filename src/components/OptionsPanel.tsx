"use client";

import { Box, Check, Flame, Footprints, Gauge, Globe, Radio } from "lucide-react";
import type { GroundMode } from "@/lib/map-style";
import type { QualityMode } from "@/lib/quality-settings";
import type { ActiveModes, VisualizationMode } from "@/types/pedestrian";

interface OptionsPanelProps {
  is3DEnabled: boolean;
  onToggle3D: () => void;
  groundMode?: GroundMode;
  onGroundModeChange?: (mode: GroundMode) => void;
  qualityMode?: QualityMode;
  onQualityModeChange?: (mode: QualityMode) => void;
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
}[] = [
  {
    id: "sensors",
    label: "Par capteurs",
    description: "Anneaux interactifs au clic",
    Icon: Radio,
  },
  {
    id: "heatmap",
    label: "Heatmap rues",
    description: "Flux thermique sur les axes",
    Icon: Flame,
  },
  {
    id: "people",
    label: "Piétons 3D",
    description: "Piétons 3D sur trottoirs",
    Icon: Footprints,
  },
];

const DENSITY_PRESETS = [10, 25, 50, 100];

const QUALITY_OPTIONS: { id: QualityMode; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "high", label: "Haute" },
  { id: "eco", label: "Éco" },
];

const GROUND_OPTIONS: { id: GroundMode; label: string }[] = [
  { id: "plan", label: "Plan" },
  { id: "satellite", label: "Satellite" },
];

export default function OptionsPanel({
  is3DEnabled,
  onToggle3D,
  groundMode = "plan",
  onGroundModeChange,
  qualityMode = "auto",
  onQualityModeChange,
  activeModes,
  onToggleMode,
  peopleDensityPercent,
  onPeopleDensityChange,
  totalCount,
}: OptionsPanelProps) {
  const renderedPeople = Math.round(totalCount * (peopleDensityPercent / 100));

  return (
    <section data-onboarding="visualization" className="pointer-events-auto absolute top-4 right-4 z-10 w-[275px] rounded-xl border-2 border-zinc-900/85 bg-white/95 p-3.5 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md">
      <div className="flex items-center justify-between border-b border-zinc-200 pb-2">
        <h2 className="text-xs font-bold tracking-wider text-zinc-900 uppercase">
          Options
        </h2>
        <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-zinc-700">
          {is3DEnabled ? "3D ON" : "2D"}
        </span>
      </div>

      {/* 3D Toggle */}
      <div className="mt-2.5 flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900">
          <Box className="h-3.5 w-3.5 text-zinc-700" />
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
              ? "border-zinc-900 bg-zinc-900"
              : "border-zinc-300 bg-zinc-200"
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
              is3DEnabled ? "translate-x-4" : "translate-x-0.5"
            }`}
          />
        </button>
      </div>

      {/* Ground Texture Mode (Plan / Satellite) */}
      {onGroundModeChange && (
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-600">
            <Globe className="h-3 w-3 text-zinc-500" />
            <span>Sol</span>
          </div>
          <div
            className="grid grid-cols-2 gap-0.5 rounded-md border border-zinc-200 bg-zinc-100 p-0.5"
            role="group"
            aria-label="Style du sol"
          >
            {GROUND_OPTIONS.map((opt) => {
              const selected = groundMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onGroundModeChange(opt.id)}
                  className={`rounded px-2 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
                    selected
                      ? "bg-zinc-900 text-white shadow-xs"
                      : "text-zinc-600 hover:text-zinc-900"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 3D Quality Selector */}
      {is3DEnabled && onQualityModeChange && (
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-600">
            <Gauge className="h-3 w-3 text-zinc-500" />
            <span>Qualité 3D</span>
          </div>
          <div
            className="grid grid-cols-3 gap-0.5 rounded-md border border-zinc-200 bg-zinc-100 p-0.5"
            role="group"
            aria-label="Qualité 3D"
          >
            {QUALITY_OPTIONS.map((opt) => {
              const selected = qualityMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onQualityModeChange(opt.id)}
                  className={`rounded px-2 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
                    selected
                      ? "bg-zinc-900 text-white shadow-xs"
                      : "text-zinc-600 hover:text-zinc-900"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Stackable Modeling Methods */}
      <div className="mt-3 border-t border-zinc-200 pt-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <p className="text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
            Modélisation (cumulable)
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          {VIZ_OPTIONS.map(({ id, label, description, Icon }) => {
            const active = activeModes[id];
            return (
              <button
                key={id}
                type="button"
                role="checkbox"
                aria-checked={active}
                onClick={() => onToggleMode(id)}
                className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition cursor-pointer ${
                  active
                    ? "border-zinc-900 bg-zinc-900 text-white shadow-xs"
                    : "border-zinc-200 bg-zinc-50 text-zinc-800 hover:border-zinc-400 hover:bg-white"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Icon
                    className={`h-3.5 w-3.5 shrink-0 ${
                      active ? "text-white" : "text-zinc-600"
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold leading-tight">
                      {label}
                    </div>
                    <div
                      className={`truncate text-[10px] leading-tight ${
                        active ? "text-zinc-300" : "text-zinc-500"
                      }`}
                    >
                      {description}
                    </div>
                  </div>
                </div>
                <span
                  className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                    active
                      ? "border-white bg-white text-zinc-900"
                      : "border-zinc-300 bg-white text-transparent"
                  }`}
                >
                  <Check className="h-3 w-3 stroke-[3]" />
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Stickmen Performance / Density Scale */}
      {activeModes.people && (
        <div className="mt-3 border-t border-zinc-200 pt-2.5">
          <div className="flex items-baseline justify-between">
            <span className="text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
              Densité piétons
            </span>
            <span className="font-mono text-[11px] font-bold text-zinc-900">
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
            aria-label="Densité des piétons pour la performance"
            className="mono-slider mt-2 w-full"
          />

          <div className="mt-1.5 grid grid-cols-4 gap-1">
            {DENSITY_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onPeopleDensityChange(preset)}
                className={`rounded px-1 py-0.5 font-mono text-[10px] font-semibold transition cursor-pointer ${
                  peopleDensityPercent === preset
                    ? "bg-zinc-900 text-white shadow-xs"
                    : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200 hover:text-zinc-900"
                }`}
              >
                {preset === 100 ? "1:1" : `${preset}%`}
              </button>
            ))}
          </div>

          <p className="mt-1.5 font-mono text-[10px] text-zinc-500">
            {renderedPeople.toLocaleString("fr-FR")} /{" "}
            {totalCount.toLocaleString("fr-FR")} piétons affichés
          </p>
        </div>
      )}
    </section>
  );
}
