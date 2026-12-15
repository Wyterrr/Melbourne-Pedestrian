import { getPedestrianMetaFromDb } from "@/lib/pedestrian-queries";

export async function GET() {
  try {
    const meta = await getPedestrianMetaFromDb();
    return Response.json(meta, {
      headers: {
        "Cache-Control": "public, s-maxage=600, stale-while-revalidate=1200",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Impossible de lire les métadonnées PostgreSQL";
    return Response.json({ error: message }, { status: 500 });
  }
}
