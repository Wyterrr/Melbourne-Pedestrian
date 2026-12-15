import type { NextRequest } from "next/server";
import {
  getPedestrianMapDataByDateFromDb,
  getPedestrianMapDataFromDb,
} from "@/lib/pedestrian-queries";
import type { PeriodMode } from "@/types/pedestrian";

const VALID_PERIODS = new Set<PeriodMode>([
  "weekday",
  "friday",
  "weekend",
  "event",
]);

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;

  const hourParam = Number(searchParams.get("hour") ?? "14");
  const hour = Number.isFinite(hourParam)
    ? Math.max(0, Math.min(23, Math.floor(hourParam)))
    : 14;

  const dateParam = searchParams.get("date");
  const rawPeriod = (searchParams.get("period") ?? "friday") as PeriodMode;
  const period: PeriodMode = VALID_PERIODS.has(rawPeriod) ? rawPeriod : "friday";

  try {
    const data =
      dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
        ? await getPedestrianMapDataByDateFromDb(dateParam, hour)
        : await getPedestrianMapDataFromDb(hour, period);

    return Response.json(data, {
      headers: {
        "Cache-Control": "public, s-maxage=120, stale-while-revalidate=300",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Impossible de lire les données PostgreSQL";
    return Response.json({ error: message }, { status: 500 });
  }
}
