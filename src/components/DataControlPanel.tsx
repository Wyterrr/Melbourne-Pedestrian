"use client";

import { Activity, Calendar, Clock, Loader2, Pause, Play, Radio } from "lucide-react";
import type { PedestrianMapResponse, PlaybackMode } from "@/types/pedestrian";

interface DataControlPanelProps {
  data: PedestrianMapResponse | null;
  loading: boolean;
  seriesLoading?: boolean;
  minDate: string;
  maxDate: string;
  playbackMode: PlaybackMode;
  onPlaybackModeChange: (mode: PlaybackMode) => void;
  selectedDate: string;
  onDateChange: (date: string) => void;
  selectedMonth: string;
  onMonthChange: (month: string) => void;
  selectedDay: number;
  maxDayInMonth: number;
  onDayChange: (day: number) => void;
  hour: number;
  maxHour: number;
  onHourChange: (hour: number) => void;
  isPlaying: boolean;
  playbackProgress: number;
  onTogglePlay: () => void;
}

function getHourContextLabel(hour: number): string {
  if (hour >= 7 && hour <= 9) return "Heure de pointe / Matin";
  if (hour >= 10 && hour <= 11) return "Fin de matinée";
  if (hour >= 12 && hour <= 14) return "Pause déjeuner / Après-midi";
  if (hour >= 15 && hour <= 16) return "Après-midi";
  if (hour >= 17 && hour <= 19) return "Heure de pointe / Soir";
  if (hour >= 20 && hour <= 22) return "Soirée";
  return "Nuit / Calme";
}

function formatNumber(n: number): string {
  return n.toLocaleString("fr-FR");
}

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

function formatDateShort(dateStr: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  return new Intl.DateTimeFormat("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${dateStr}T12:00:00Z`));
}

export default function DataControlPanel({
  data,
  loading,
  seriesLoading = false,
  minDate,
  maxDate,
  playbackMode,
  onPlaybackModeChange,
  selectedDate,
  onDateChange,
  selectedMonth,
  onMonthChange,
  selectedDay,
  maxDayInMonth,
  onDayChange,
  hour,
  maxHour,
  onHourChange,
  isPlaying,
  playbackProgress,
  onTogglePlay,
}: DataControlPanelProps) {
  const activeDate =
    playbackMode === "hourly"
      ? selectedDate
      : `${selectedMonth}-${String(selectedDay).padStart(2, "0")}`;

  return (
    <header className="pointer-events-auto absolute top-4 left-4 z-10 w-[360px] max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-300/90 bg-white/94 p-3.5 shadow-[0_10px_28px_rgba(15,23,42,0.09)] backdrop-blur-md">
      {/* Title & live metrics */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-2.5 w-2.5 shrink-0 rounded-full bg-teal-600 ring-4 ring-teal-500/20" />
          <h1 className="text-xs font-bold tracking-wider text-slate-900 uppercase">
            MELBOURNE — DONNÉES PIÉTONNES
          </h1>
        </div>
        {loading && (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-teal-600" />
        )}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50/80 px-2.5 py-0.5 font-mono font-semibold text-teal-900">
          <Activity className="h-3 w-3 text-teal-600" />
          {data ? `${formatNumber(data.totalCount)} piétons/h` : "Chargement…"}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50/80 px-2.5 py-0.5 font-mono font-medium text-sky-900">
          <Radio className="h-3 w-3 text-sky-600" />
          {data ? `${data.activeSensors} capteurs actifs` : "—"}
        </span>
      </div>

      {/* Playback Mode Switcher */}
      <div className="mt-3 grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100/80 p-0.5">
        <button
          type="button"
          onClick={() => onPlaybackModeChange("hourly")}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
            playbackMode === "hourly"
              ? "bg-teal-600 text-white shadow-xs"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          <Clock className="h-3 w-3" />
          <span>Horaire (24h)</span>
        </button>
        <button
          type="button"
          onClick={() => onPlaybackModeChange("daily")}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
            playbackMode === "daily"
              ? "bg-teal-600 text-white shadow-xs"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          <Calendar className="h-3 w-3" />
          <span>Quotidien (1 mois)</span>
        </button>
      </div>

      {/* Date / Month & Play Controls */}
      <div className="mt-2.5 flex items-center justify-between gap-2">
        {playbackMode === "hourly" ? (
          <input
            type="date"
            min={minDate}
            max={maxDate}
            value={selectedDate}
            onChange={(e) => {
              if (e.target.value) onDateChange(e.target.value);
            }}
            aria-label="Date sélectionnée"
            className="h-8 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs font-medium text-slate-900 outline-none focus:border-teal-600"
          />
        ) : (
          <div className="flex flex-1 items-center gap-1.5">
            <input
              type="month"
              min={minDate.slice(0, 7)}
              max={maxDate.slice(0, 7)}
              value={selectedMonth}
              onChange={(e) => {
                if (e.target.value) onMonthChange(e.target.value);
              }}
              aria-label="Mois sélectionné"
              className="h-8 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 font-mono text-xs font-medium text-slate-900 outline-none focus:border-teal-600"
            />
            <select
              value={hour}
              onChange={(e) => onHourChange(Number(e.target.value))}
              aria-label="Heure fixe"
              className="h-8 rounded-lg border border-slate-300 bg-white px-1.5 font-mono text-xs font-semibold text-slate-900 outline-none focus:border-teal-600 cursor-pointer"
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {formatHour(h)}
                </option>
              ))}
            </select>
          </div>
        )}

        <button
          type="button"
          onClick={onTogglePlay}
          disabled={seriesLoading}
          title={
            isPlaying
              ? "Mettre en pause"
              : playbackMode === "hourly"
                ? `Boucle 10s (00:00 → ${formatHour(maxHour)})`
                : `Boucle 10s (Jour 1 → ${maxDayInMonth})`
          }
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition cursor-pointer disabled:opacity-60 ${
            isPlaying
              ? "border-teal-700 bg-teal-600 text-white shadow-xs"
              : "border-teal-600 bg-teal-50 text-teal-700 hover:bg-teal-600 hover:text-white"
          }`}
        >
          {seriesLoading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : isPlaying ? (
            <Pause className="h-3.5 w-3.5" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      {/* Active timestamp readout & Slider */}
      <div className="mt-2.5 border-t border-slate-200 pt-2.5">
        <div className="flex items-baseline justify-between">
          <span className="text-xs font-bold capitalize text-slate-900">
            {formatDateShort(activeDate)} ·{" "}
            <span className="text-teal-700">{formatHour(hour)}</span>
          </span>
          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
            {getHourContextLabel(hour)}
          </span>
        </div>

        {playbackMode === "hourly" ? (
          <div className="mt-2">
            <input
              type="range"
              min={0}
              max={maxHour}
              step={1}
              value={Math.min(hour, maxHour)}
              onChange={(e) => onHourChange(Number(e.target.value))}
              aria-label="Heure de la journée"
              className="mono-slider w-full"
            />
            <div className="mt-1 flex justify-between font-mono text-[10px] text-slate-400">
              <span>00:00</span>
              <span>{formatHour(Math.floor(maxHour / 2))}</span>
              <span>{formatHour(maxHour)}</span>
            </div>
          </div>
        ) : (
          <div className="mt-2">
            <input
              type="range"
              min={1}
              max={maxDayInMonth}
              step={1}
              value={selectedDay}
              onChange={(e) => onDayChange(Number(e.target.value))}
              aria-label="Jour du mois"
              className="mono-slider w-full"
            />
            <div className="mt-1 flex justify-between font-mono text-[10px] text-slate-400">
              <span>Jour 1</span>
              <span>Jour {Math.ceil(maxDayInMonth / 2)}</span>
              <span>Jour {maxDayInMonth}</span>
            </div>
          </div>
        )}

        {isPlaying && (
          <div className="mt-2 flex items-center gap-2">
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full bg-teal-600 transition-[width] duration-75"
                style={{ width: `${Math.round(playbackProgress * 100)}%` }}
              />
            </div>
            <span className="font-mono text-[9px] font-semibold text-teal-700">
              LOOP 10s
            </span>
          </div>
        )}
      </div>
    </header>
  );
}
