import { fetchLatency, fetchResourceHistory } from './api/komari';
import { refreshDelay, sameHistory } from './history';
import { createLatencyCache } from './latencyCache';
import type { HistoryMetric, LatencyQuery } from './domain';
import type { Route } from './router';

type HistoryState = {
  route: Route;
  history: LatencyQuery | null;
  historyRange: number;
  displayedHistoryRange: number | null;
  historyStatus: 'loading' | 'ready' | 'error';
};

export function createHistoryController(state: HistoryState, hooks: {
  allowed(uuid: string): boolean;
  render(): void;
  recheckAccess(error: unknown): boolean;
}) {
  const { allowed, render, recheckAccess } = hooks;
  let historyPending = false;
  // 24,000 points across metrics, including all probe series.
  const newHistoryCaches = () => ({
    latency: createLatencyCache(fetchLatency, { maxPoints: 12_000 }),
    cpu: createLatencyCache((uuid, hours, signal) => fetchResourceHistory(uuid, hours, 'cpu', signal), { maxPoints: 3000 }),
    mem: createLatencyCache((uuid, hours, signal) => fetchResourceHistory(uuid, hours, 'mem', signal), { maxPoints: 3000 }),
    network: createLatencyCache((uuid, hours, signal) => fetchResourceHistory(uuid, hours, 'network', signal), { maxPoints: 6000 }),
  });
  let historyCaches = newHistoryCaches();
  let historyRequestId = 0;
  let historyRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  const clearHistoryRefresh = (): void => {
    if (historyRefreshTimer !== null) {
      clearTimeout(historyRefreshTimer);
      historyRefreshTimer = null;
    }
  };

  const cancelHistory = (metric?: HistoryMetric, uuid?: string, hours?: number): void => {
    clearHistoryRefresh();
    historyRequestId += 1;
    historyPending = false;
    for (const [key, cache] of Object.entries(historyCaches)) {
      if (key === metric) cache.cancelExcept(uuid, hours);
      else cache.cancelExcept();
    }
  };

  /**
   * Shows cached data for the node and range at once when there is any, then
   * refreshes it; `refresh` skips the cache for the periodic update.
   */
  const loadHistory = (uuid: string, metric: HistoryMetric, hours: number, refresh = false): void => {
    if (!allowed(uuid)) return;
    cancelHistory(metric, uuid, hours);
    const requestId = historyRequestId;
    const current = (): boolean => allowed(uuid) && requestId === historyRequestId
      && state.route.type === 'detail' && state.route.uuid === uuid && (state.route.metric ?? 'latency') === metric && state.historyRange === hours;
    const cache = historyCaches[metric];
    const cached = refresh ? null : cache.peek(uuid, hours);
    if (cached) {
      state.history = cached.query;
      state.displayedHistoryRange = hours;
      state.historyStatus = 'ready';
      render();
      const delay = refreshDelay(hours, cached.query);
      if (cached.ageMs < delay) {
        historyRefreshTimer = setTimeout(() => loadHistory(uuid, metric, hours, true), delay - cached.ageMs);
        return;
      }
    } else if (state.displayedHistoryRange !== hours || state.historyStatus === 'error') {
      state.historyStatus = 'loading';
      render();
    }
    historyPending = true;
    void cache.fetch(uuid, hours).then((query) => {
      if (!current()) {
        return;
      }
      historyPending = false;
      if (!sameHistory(state.history, query)) state.history = query;
      state.displayedHistoryRange = hours;
      state.historyStatus = 'ready';
      render();
      historyRefreshTimer = setTimeout(() => loadHistory(uuid, metric, hours, true), refreshDelay(hours, query));
    }).catch((error: unknown) => {
      if (!current()) {
        return;
      }
      historyPending = false;
      if (recheckAccess(error)) return;
      state.historyStatus = 'error';
      render();
      historyRefreshTimer = setTimeout(() => loadHistory(uuid, metric, hours, true), 15_000);
    });
  };

  return {
    loadHistory, cancelHistory,
    pending: () => historyPending,
    prefetch(metric: HistoryMetric, uuid: string, hours: number) {
      const cache = historyCaches[metric];
      cache.prefetch(uuid, hours, refreshDelay(hours, cache.peek(uuid, hours)?.query), recheckAccess);
    },
    clear() {
      cancelHistory();
      historyCaches = newHistoryCaches();
    },
    prune() {
      for (const cache of Object.values(historyCaches)) cache.pruneExpired();
    },
  };
}
