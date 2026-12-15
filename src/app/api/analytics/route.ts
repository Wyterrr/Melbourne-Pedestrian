import type { NextRequest } from "next/server";
import { getAnalyticsMapData } from "@/lib/analytics-queries";
import { resolveCityId } from "@/lib/cities";
import type { AnalyticsMode } from "@/types/analytics";

const VALID_MODES = new Set<AnalyticsMode>([
  "recovery",
  "profile",
  "direction",
  "timeline",
  "nightlife",
  "commute",
]);

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const city = resolveCityId(searchParams.get("city"));

  const rawMode = (searchParams.get("mode") ?? "recovery") as AnalyticsMode;
  const mode: AnalyticsMode = VALID_MODES.has(rawMode) ? rawMode : "recovery";

  const yearParam = Number(searchParams.get("year") ?? "2026");
  const year = Number.isFinite(yearParam)
    ? Math.max(2009, Math.min(2026, Math.floor(yearParam)))
    : 2026;

  const hourParam = Number(searchParams.get("hour") ?? "8");
  const hour = Number.isFinite(hourParam)
    ? Math.max(0, Math.min(23, Math.floor(hourParam)))
    : 8;

  try {
    const data = await getAnalyticsMapData(mode, year, hour, city);
    return Response.json(data, {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Impossible de charger les analyses PostgreSQL";
    return Response.json({ error: message }, { status: 500 });
  }
}
