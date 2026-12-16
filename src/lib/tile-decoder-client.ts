import { decodeZ14TileBuffer, type DecodedTileResult } from "@/lib/tile-decoder";

interface PendingRequest {
  resolve: (res: DecodedTileResult) => void;
  reject: (err: unknown) => void;
}

let workerInstance: Worker | null = null;
let workerFailed = false;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingRequest>();

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === "undefined") return null;
  if (workerInstance) return workerInstance;

  try {
    workerInstance = new Worker(
      new URL("./tile-decoder.worker.ts", import.meta.url)
    );
    workerInstance.onmessage = (
      event: MessageEvent<{
        id: number;
        result?: DecodedTileResult;
        error?: string;
      }>
    ) => {
      const { id, result, error } = event.data;
      const pending = pendingRequests.get(id);
      if (!pending) return;
      pendingRequests.delete(id);
      if (error || !result) {
        pending.reject(new Error(error ?? "Worker returned empty result"));
      } else {
        pending.resolve(result);
      }
    };
    workerInstance.onerror = () => {
      workerFailed = true;
      for (const [, pending] of pendingRequests) {
        pending.reject(new Error("Tile decoder worker crashed"));
      }
      pendingRequests.clear();
      workerInstance?.terminate();
      workerInstance = null;
    };
    return workerInstance;
  } catch {
    workerFailed = true;
    return null;
  }
}

export async function decodeZ14TileInWorker(
  buf: ArrayBuffer,
  x: number,
  y: number,
  zoom: number,
  coverageCenter: [number, number]
): Promise<DecodedTileResult> {
  const worker = getWorker();
  if (!worker) {
    return decodeZ14TileBuffer(buf, x, y, zoom, coverageCenter);
  }

  const id = nextRequestId++;
  // Copy buffer before transferring so the caller's cached ArrayBuffer stays intact
  const transferCopy = buf.slice(0);

  return new Promise<DecodedTileResult>((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
    try {
      worker.postMessage(
        { id, buf: transferCopy, x, y, zoom, coverageCenter },
        [transferCopy]
      );
    } catch {
      pendingRequests.delete(id);
      resolve(decodeZ14TileBuffer(buf, x, y, zoom, coverageCenter));
    }
  });
}
