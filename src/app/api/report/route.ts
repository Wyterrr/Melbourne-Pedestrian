import type { NextRequest } from "next/server";
import { resolveCityId } from "@/lib/cities";
import { getCityReportData } from "@/lib/report-queries";

export async function GET(request: NextRequest) {
  const city = resolveCityId(request.nextUrl.searchParams.get("city"));

  try {
    const report = await getCityReportData(city);
    return Response.json(report, {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Impossible de générer le rapport analytique PostgreSQL";
    return Response.json({ error: message }, { status: 500 });
  }
}
