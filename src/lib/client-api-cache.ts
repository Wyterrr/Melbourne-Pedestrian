import { LruCache } from "@/lib/lru-cache";

const clientApiCache = new LruCache<string, unknown>(180, 5 * 60 * 1000);
const inFlightRequests = new Map<string, Promise<unknown>>();

export async function cachedFetchJson<T>(
  url: string,
  options?: { signal?: AbortSignal; ttlMs?: number }
): Promise<T> {
  const cached = clientApiCache.get(url);
  if (cached !== undefined) {
    return cached as T;
  }

  let shared = inFlightRequests.get(url) as Promise<T> | undefined;
  if (!shared) {
    shared = fetch(url)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) {
          throw new Error(
            (json as { error?: string } | null)?.error ??
              `Erreur HTTP ${res.status}`
          );
        }
        clientApiCache.set(url, json, options?.ttlMs);
        return json as T;
      })
      .finally(() => {
        inFlightRequests.delete(url);
      });
    inFlightRequests.set(url, shared);
  }

  const signal = options?.signal;
  if (!signal) {
    return shared;
  }

  if (signal.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    shared!.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

export function scheduleIdlePrefetch(urls: string[]): () => void {
  if (typeof window === "undefined" || urls.length === 0) {
    return () => {};
  }
  const pending = urls.filter((u) => !clientApiCache.has(u));
  if (pending.length === 0) return () => {};

  let cancelled = false;
  let idx = 0;

  const pump = () => {
    if (cancelled || idx >= pending.length) return;
    const url = pending[idx++];
    if (clientApiCache.has(url)) {
      scheduleNext();
      return;
    }
    void cachedFetchJson(url)
      .catch(() => {})
      .finally(() => {
        if (!cancelled) scheduleNext();
      });
  };

  const scheduleNext = () => {
    if (cancelled || idx >= pending.length) return;
    const ric = (
      window as unknown as {
        requestIdleCallback?: (
          cb: () => void,
          opts?: { timeout: number }
        ) => number;
      }
    ).requestIdleCallback;
    if (ric) {
      ric(pump, { timeout: 2000 });
    } else {
      setTimeout(pump, 250);
    }
  };

  scheduleNext();
  return () => {
    cancelled = true;
  };
}
