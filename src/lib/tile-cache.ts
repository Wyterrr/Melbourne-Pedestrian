import { LruCache } from "@/lib/lru-cache";

const CACHE_NAME = "openfreemap-z14-pbf-v1";
const TILE_MEMORY_CACHE = new LruCache<string, ArrayBuffer>(64, 30 * 60 * 1000);
const IN_FLIGHT_TILE_FETCHES = new Map<string, Promise<ArrayBuffer | null>>();

export function hasTileInMemoryCache(url: string): boolean {
  return TILE_MEMORY_CACHE.has(url);
}

export async function fetchCachedTileBuffer(
  url: string
): Promise<ArrayBuffer | null> {
  const mem = TILE_MEMORY_CACHE.get(url);
  if (mem) return mem;

  const existing = IN_FLIGHT_TILE_FETCHES.get(url);
  if (existing) return existing;

  const promise = (async () => {
    try {
      if (typeof caches !== "undefined") {
        try {
          const cache = await caches.open(CACHE_NAME);
          const matched = await cache.match(url);
          if (matched) {
            const buf = await matched.arrayBuffer();
            TILE_MEMORY_CACHE.set(url, buf);
            return buf;
          }
        } catch {
          // Cache API may be restricted in private mode or non-secure origins
        }
      }

      const res = await fetch(url);
      if (!res.ok) return null;

      if (typeof caches !== "undefined") {
        try {
          const cache = await caches.open(CACHE_NAME);
          void cache.put(url, res.clone());
        } catch {
          // Ignore cache write errors
        }
      }

      const buf = await res.arrayBuffer();
      TILE_MEMORY_CACHE.set(url, buf);
      return buf;
    } catch {
      return null;
    } finally {
      IN_FLIGHT_TILE_FETCHES.delete(url);
    }
  })();

  IN_FLIGHT_TILE_FETCHES.set(url, promise);
  return promise;
}
