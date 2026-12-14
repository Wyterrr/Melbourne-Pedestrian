import type { NextRequest } from "next/server";
import { getSensorAnalyticsDetail } from "@/lib/analytics-queries";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const locationId = Number(id);

  if (!Number.isInteger(locationId) || locationId <= 0) {
    return Response.json(
      { error: "Identifiant de capteur invalide" },
      { status: 400 }
    );
  }

  try {
    const detail = await getSensorAnalyticsDetail(locationId);
    if (!detail) {
      return Response.json(
        { error: "Capteur introuvable" },
        { status: 404 }
      );
    }

    return Response.json(detail, {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Impossible de charger le détail du capteur";
    return Response.json({ error: message }, { status: 500 });
  }
}
