import type { NextRequest } from "next/server";
import { getPedestrianSeriesFromDb } from "@/lib/pedestrian-queries";
import type { PlaybackMode } from "@/types/pedestrian";

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const modeParam = searchParams.get("mode");
  const mode: PlaybackMode = modeParam === "daily" ? "daily" : "hourly";
  const date = searchParams.get("date") ?? undefined;
  const month = searchParams.get("month") ?? undefined;
  const hourRaw = Number(searchParams.get("hour") ?? "14");
  const hour = Number.isFinite(hourRaw)
    ? Math.max(0, Math.min(23, Math.floor(hourRaw)))
    : 14;

  try {
    const series = await getPedestrianSeriesFromDb({
      mode,
      date,
      month,
      hour,
    });
    return Response.json(series, {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Impossible de charger la série temporelle";
    return Response.json({ error: message }, { status: 500 });
  }
}
