import { getCitiesAvailabilityFromDb } from "@/lib/pedestrian-queries";

export async function GET() {
  try {
    const cities = await getCitiesAvailabilityFromDb();
    return Response.json(
      { cities },
      {
        headers: {
          "Cache-Control": "public, s-maxage=120, stale-while-revalidate=300",
        },
      }
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Impossible de lire les villes disponibles";
    return Response.json({ error: message }, { status: 500 });
  }
}
