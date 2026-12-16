import { decodeZ14TileBuffer } from "@/lib/tile-decoder";

interface WorkerDecodeRequest {
  id: number;
  buf: ArrayBuffer;
  x: number;
  y: number;
  zoom: number;
  coverageCenter: [number, number];
}

self.onmessage = (event: MessageEvent<WorkerDecodeRequest>) => {
  const { id, buf, x, y, zoom, coverageCenter } = event.data;
  try {
    const result = decodeZ14TileBuffer(buf, x, y, zoom, coverageCenter);
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({
      id,
      error: err instanceof Error ? err.message : "Tile decode error",
    });
  }
};
