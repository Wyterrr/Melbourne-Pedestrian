"use client";

import {
  Activity,
  Calendar,
  CalendarRange,
  Clock,
  Loader2,
  Pause,
  Play,
  Radio,
} from "lucide-react";
import { DailySparklineChart } from "@/components/AnalyticsCharts";
import CitySwitcher from "@/components/CitySwitcher";
import { getCityConfig, type CityId } from "@/lib/cities";
import type { SolarPosition } from "@/lib/solar";
import type {
  HourlyProfilePoint,
  PedestrianMapResponse,
  PlaybackMode,
} from "@/types/pedestrian";

interface DataControlPanelProps {
  selectedCity: CityId;
  onCityChange: (city: CityId) => void;
  hasCityData?: boolean;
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
  selectedYear: number;
  onYearChange: (year: number) => void;
  selectedMonthNum: number;
  minMonthInYear: number;
  maxMonthInYear: number;
  onMonthNumChange: (monthNum: number) => void;
  hour: number;
  maxHour: number;
  onHourChange: (hour: number) => void;
  isPlaying: boolean;
  playbackProgress: number;
  onTogglePlay: () => void;
  hourlyProfile?: HourlyProfilePoint[];
  solar?: SolarPosition;
}

const MONTH_NAMES_FR = [
  "Jan",
  "Fév",
  "Mar",
  "Avr",
  "Mai",
  "Juin",
  "Juil",
  "Aoû",
  "Sep",
  "Oct",
  "Nov",
  "Déc",
];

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

function formatMonthYear(year: number, monthNum: number): string {
  const dt = new Date(Date.UTC(year, monthNum - 1, 15));
  return new Intl.DateTimeFormat("fr-FR", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(dt);
}

export default function DataControlPanel({
  selectedCity,
  onCityChange,
  hasCityData = true,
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
  selectedYear,
  onYearChange,
  selectedMonthNum,
  minMonthInYear,
  maxMonthInYear,
  onMonthNumChange,
  hour,
  maxHour,
  onHourChange,
  isPlaying,
  playbackProgress,
  onTogglePlay,
  hourlyProfile,
  solar,
}: DataControlPanelProps) {
  const cityCfg = getCityConfig(selectedCity);
  const activeDate =
    playbackMode === "hourly"
      ? selectedDate
      : `${selectedMonth}-${String(selectedDay).padStart(2, "0")}`;

  const minYear = Number(minDate.slice(0, 4)) || 2009;
  const maxYear = Number(maxDate.slice(0, 4)) || 2026;
  const yearsList = Array.from(
    { length: Math.max(1, maxYear - minYear + 1) },
    (_, i) => maxYear - i
  );

  return (
    <header data-onboarding="timeline" className="pointer-events-auto absolute top-4 left-4 z-10 w-[352px] max-w-[calc(100vw-2rem)] rounded-xl border-2 border-zinc-900/85 bg-white/95 p-3.5 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md">
      {/* Title & live metrics */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-2 w-2 shrink-0 rounded-full bg-zinc-900" />
          <h1 className="text-xs font-bold tracking-wider text-zinc-900 uppercase">
            {cityCfg.shortLabel} — DONNÉES PIÉTONNES
          </h1>
        </div>
        {loading && (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-zinc-600" />
        )}
      </div>

      {/* City Switcher */}
      <div className="mt-2">
        <CitySwitcher selectedCity={selectedCity} onSelectCity={onCityChange} />
      </div>

      {!hasCityData && (
        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-snug text-amber-900">
          Aucune mesure piétonne active pour {cityCfg.name} sur l&apos;API Open Data pour le moment.
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-zinc-100 px-2 py-0.5 font-mono font-semibold text-zinc-900">
          <Activity className="h-3 w-3 text-zinc-700" />
          {data ? `${formatNumber(data.totalCount)} piétons/h` : "Chargement…"}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono font-medium text-zinc-700">
          <Radio className="h-3 w-3 text-zinc-600" />
          {data ? `${data.activeSensors} capteurs actifs` : "—"}
        </span>
      </div>

      {/* Playback Mode Switcher */}
      <div className="mt-2.5 grid grid-cols-3 gap-1 rounded-lg border border-zinc-200 bg-zinc-100/80 p-0.5">
        <button
          type="button"
          onClick={() => onPlaybackModeChange("hourly")}
          className={`inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
            playbackMode === "hourly"
              ? "bg-zinc-900 text-white shadow-xs"
              : "text-zinc-600 hover:text-zinc-900"
          }`}
        >
          <Clock className="h-3 w-3" />
          <span>24h</span>
        </button>
        <button
          type="button"
          onClick={() => onPlaybackModeChange("daily")}
          className={`inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
            playbackMode === "daily"
              ? "bg-zinc-900 text-white shadow-xs"
              : "text-zinc-600 hover:text-zinc-900"
          }`}
        >
          <Calendar className="h-3 w-3" />
          <span>1 mois</span>
        </button>
        <button
          type="button"
          onClick={() => onPlaybackModeChange("yearly")}
          className={`inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
            playbackMode === "yearly"
              ? "bg-zinc-900 text-white shadow-xs"
              : "text-zinc-600 hover:text-zinc-900"
          }`}
        >
          <CalendarRange className="h-3 w-3" />
          <span>1 an</span>
        </button>
      </div>

      {/* Date / Month / Year & Play Controls */}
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
            className="h-8 flex-1 rounded-lg border border-zinc-300 bg-white px-2.5 font-mono text-xs font-medium text-zinc-900 outline-none focus:border-zinc-900"
          />
        ) : playbackMode === "daily" ? (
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
              className="h-8 min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-2 font-mono text-xs font-medium text-zinc-900 outline-none focus:border-zinc-900"
            />
            <select
              value={hour}
              onChange={(e) => onHourChange(Number(e.target.value))}
              aria-label="Heure fixe"
              className="h-8 rounded-lg border border-zinc-300 bg-white px-1.5 font-mono text-xs font-semibold text-zinc-900 outline-none focus:border-zinc-900 cursor-pointer"
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {formatHour(h)}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="flex flex-1 items-center gap-1.5">
            <select
              value={selectedYear}
              onChange={(e) => onYearChange(Number(e.target.value))}
              aria-label="Année sélectionnée"
              className="h-8 flex-1 rounded-lg border border-zinc-300 bg-white px-2 font-mono text-xs font-semibold text-zinc-900 outline-none focus:border-zinc-900 cursor-pointer"
            >
              {yearsList.map((y) => (
                <option key={y} value={y}>
                  Année {y}
                </option>
              ))}
            </select>
            <select
              value={hour}
              onChange={(e) => onHourChange(Number(e.target.value))}
              aria-label="Heure fixe"
              className="h-8 rounded-lg border border-zinc-300 bg-white px-1.5 font-mono text-xs font-semibold text-zinc-900 outline-none focus:border-zinc-900 cursor-pointer"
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
                ? `Lecture 10s par jour (00:00 → ${formatHour(maxHour)}), puis jour suivant`
                : playbackMode === "daily"
                  ? `Boucle 10s (Jour 1 → ${maxDayInMonth})`
                  : `Boucle 10s (${MONTH_NAMES_FR[minMonthInYear - 1]} → ${MONTH_NAMES_FR[maxMonthInYear - 1]})`
          }
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition cursor-pointer disabled:opacity-60 ${
            isPlaying
              ? "border-zinc-900 bg-zinc-900 text-white shadow-xs"
              : "border-zinc-900 bg-white text-zinc-900 hover:bg-zinc-900 hover:text-white"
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
      <div className="mt-2.5 border-t border-zinc-200 pt-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xs font-bold capitalize text-zinc-900">
            {playbackMode === "yearly"
              ? `${formatMonthYear(selectedYear, selectedMonthNum)} · ${formatHour(hour)}`
              : `${formatDateShort(activeDate)} · ${formatHour(hour)}`}
          </span>
          <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600">
            {playbackMode === "yearly"
              ? "Moyenne mensuelle"
              : getHourContextLabel(hour)}
          </span>
        </div>

        {playbackMode === "hourly" ? (
          <div className="mt-2">
            {hourlyProfile && hourlyProfile.length > 0 && (
              <DailySparklineChart
                profile={hourlyProfile}
                activeHour={Math.min(hour, maxHour)}
                sunriseHour={solar?.sunriseHourLocal}
                sunsetHour={solar?.sunsetHourLocal}
                onSelectHour={onHourChange}
              />
            )}
            <input
              type="range"
              min={0}
              max={maxHour}
              step={1}
              value={Math.min(hour, maxHour)}
              onChange={(e) => onHourChange(Number(e.target.value))}
              aria-label="Heure de la journée"
              className="mono-slider mt-2 w-full"
            />
            <div className="mt-1 flex justify-between font-mono text-[10px] text-zinc-500">
              <span>00:00</span>
              <span>{formatHour(Math.floor(maxHour / 2))}</span>
              <span>{formatHour(maxHour)}</span>
            </div>
          </div>
        ) : playbackMode === "daily" ? (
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
            <div className="mt-1 flex justify-between font-mono text-[10px] text-zinc-500">
              <span>Jour 1</span>
              <span>Jour {Math.ceil(maxDayInMonth / 2)}</span>
              <span>Jour {maxDayInMonth}</span>
            </div>
          </div>
        ) : (
          <div className="mt-2">
            <input
              type="range"
              min={minMonthInYear}
              max={maxMonthInYear}
              step={1}
              value={Math.max(
                minMonthInYear,
                Math.min(maxMonthInYear, selectedMonthNum)
              )}
              onChange={(e) => onMonthNumChange(Number(e.target.value))}
              aria-label="Mois de l'année"
              className="mono-slider w-full"
            />
            <div className="mt-1 flex justify-between font-mono text-[10px] text-zinc-500">
              <span>{MONTH_NAMES_FR[minMonthInYear - 1]}</span>
              <span>
                {
                  MONTH_NAMES_FR[
                    Math.floor((minMonthInYear + maxMonthInYear) / 2) - 1
                  ]
                }
              </span>
              <span>{MONTH_NAMES_FR[maxMonthInYear - 1]}</span>
            </div>
          </div>
        )}

        {isPlaying && (
          <div className="mt-2 flex items-center gap-2">
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-zinc-200">
              <div
                className="h-full bg-zinc-900 transition-[width] duration-75"
                style={{ width: `${Math.round(playbackProgress * 100)}%` }}
              />
            </div>
            <span className="font-mono text-[9px] font-semibold text-zinc-700">
              LOOP 10s
            </span>
          </div>
        )}
      </div>
    </header>
  );
}
