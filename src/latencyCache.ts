import type { LatencyQuery } from './domain';

export type LatencyLoader = (uuid: string, hours: number, signal: AbortSignal) => Promise<LatencyQuery>;

export type LatencyCache = {
  /** A result younger than the cache's maximum age, with its age. */
  peek: (uuid: string, hours: number) => { query: LatencyQuery; ageMs: number } | null;
  /** Loads fresh data, sharing a request already in flight for the same node and range. */
  fetch: (uuid: string, hours: number) => Promise<LatencyQuery>;
  /** Warms the cache unless it already holds a result younger than `freshMs`. */
  prefetch: (uuid: string, hours: number, freshMs: number, onError?: (error: unknown) => void) => void;
  /** Releases expired results even if their node or range is never opened again. */
  pruneExpired: () => void;
  cancelExcept: (uuid?: string, hours?: number) => void;
};

/**
 * In-memory latency results per node and range, so range switches, returning
 * to a node and hover prefetches show data at once. Nothing is persisted, so
 * an old visit's data is never shown as current.
 */
export function createLatencyCache(
  load: LatencyLoader,
  options: { maxAgeMs?: number; maxEntries?: number; maxPoints?: number; now?: () => number } = {},
): LatencyCache {
  const maxAgeMs = options.maxAgeMs ?? 5 * 60_000;
  const maxEntries = options.maxEntries ?? 24;
  // The API can return up to 480 points per series. Multi-probe queries use
  // more of the cache than single-series queries.
  const maxPoints = options.maxPoints ?? maxEntries * 480;
  const now = options.now ?? Date.now;
  const entries = new Map<string, { query: LatencyQuery; at: number; points: number }>();
  const inflight = new Map<string, { request: Promise<LatencyQuery>; controller: AbortController }>();
  const key = (uuid: string, hours: number): string => `${uuid}:${hours}`;
  let cachedPoints = 0;

  const remove = (id: string): void => {
    const entry = entries.get(id);
    if (!entry) return;
    cachedPoints -= entry.points;
    entries.delete(id);
  };

  const pruneExpired = (at = now()): void => {
    for (const [id, entry] of entries) {
      if (at - entry.at > maxAgeMs) remove(id);
    }
  };

  const peek: LatencyCache['peek'] = (uuid, hours) => {
    const id = key(uuid, hours);
    const entry = entries.get(id);
    if (!entry) return null;
    const ageMs = now() - entry.at;
    if (ageMs <= maxAgeMs) return { query: entry.query, ageMs };
    remove(id);
    return null;
  };

  const fetch: LatencyCache['fetch'] = (uuid, hours) => {
    const id = key(uuid, hours);
    const pending = inflight.get(id);
    if (pending) {
      return pending.request;
    }
    const controller = new AbortController();
    const request = load(uuid, hours, controller.signal).then((query) => {
      controller.signal.throwIfAborted();
      const at = now();
      pruneExpired(at);
      remove(id);
      const points = query.series.reduce((count, series) => count + series.points.length, 0);
      if (points > maxPoints) return query;
      entries.set(id, { query, at, points });
      cachedPoints += points;
      // Maps keep insertion order, so the first key is the least recently stored.
      while (entries.size > maxEntries || cachedPoints > maxPoints) {
        remove(entries.keys().next().value!);
      }
      return query;
    }).catch((error: unknown) => {
      controller.signal.throwIfAborted();
      throw error;
    }).finally(() => {
      if (inflight.get(id)?.controller === controller) inflight.delete(id);
    });
    inflight.set(id, { request, controller });
    return request;
  };

  const prefetch: LatencyCache['prefetch'] = (uuid, hours, freshMs, onError) => {
    if (inflight.size > 0) return;
    const cached = peek(uuid, hours);
    if (!cached || cached.ageMs > freshMs) {
      fetch(uuid, hours).catch((error: unknown) => onError?.(error));
    }
  };

  const cancelExcept: LatencyCache['cancelExcept'] = (uuid, hours) => {
    for (const [id, pending] of inflight) {
      if (uuid !== undefined && hours !== undefined && id === key(uuid, hours)) continue;
      inflight.delete(id);
      pending.controller.abort();
    }
  };

  return { peek, fetch, prefetch, pruneExpired, cancelExcept };
}
