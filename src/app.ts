import { clearFlags, releaseFlags } from './views/flags';
import { installShortcuts } from './views/shortcuts';
import { type ChartCursor } from './views/chart';
import { healthMonitor, issue, type Issue } from './health';
import { createHistoryController } from './historyController';
import {
  createLiveSocket,
  fetchLoadRecordTimes,
  fetchNodeMetadata,
  fetchPingTasks,
  fetchPublicSettings,
  isAccessDenied,
  type LiveSocketStatus,
} from './api/komari';
import type { HistoryMetric, LatencyQuery, LiveReport, LiveSnapshot, NodeMetadata, NodeState, PingTask } from './domain';
import { liveReportChanged, reconcileLiveSnapshot } from './live';
import { formatRefreshTime } from './format';
import { parseLatencyRange, resolveLatencyTargets, toggleVisibleTasks } from './latency';
import {
  parseLatencyColorRegistry,
  reconcileLatencyColors,
  serializeLatencyColorRegistry,
  type NodeLatencyColorRegistry,
} from './latencyColors';
import { legacyRoutePath, currentRoute, navigate, routeKey, type Route } from './router';
import { STATUS_FINE_HOURS, STATUS_HISTORY_HOURS, createOutageHistory } from './statusHistory';
import { setChartOffline } from './views/chart';
import { dismissMetricMenuOutside, renderDetailView, updateDetailCore } from './views/detail';
import { updateText } from './views/dom';
import { renderNodeList, updateNodeRows } from './views/nodes';
import { renderNodeSwitcher, updateNodeSwitcher } from './views/switcher';
import type { StatusView } from './views/status';

const DEFAULT_LATENCY_HOURS = 24;
const TASK_TTL = 5 * 60_000;
const LIVE_REFRESH_MS = 3000;
const LIVE_STALE_MS = 3 * LIVE_REFRESH_MS;
const METADATA_REFRESH_MS = 60_000;

type HistoryStatus = 'loading' | 'ready' | 'error';
type MetadataStatus = 'loading' | 'ready' | 'denied';

type ApplicationState = {
  nodes: NodeMetadata[];
  reports: Map<string, LiveReport>;
  online: Set<string>;
  tasks: PingTask[];
  tasksReady: boolean;
  metadataStatus: MetadataStatus;
  selectedGroup: string;
  lastUpdate: number | null;
  lastSnapshotTimestamp: number | null;
  liveConnection: LiveSocketStatus;
  route: Route;
  routeKey: string;
  historyRange: number;
  history: LatencyQuery | null;
  displayedHistoryRange: number | null;
  historyStatus: HistoryStatus;
  visibleTaskIds: string[] | null;
  statusFine: number[] | null;
  statusCoarse: number[] | null;
};

const LATENCY_RANGE_KEY = 'komari-btop-minimal:latency-range:v1';

/** The latency range last picked on any detail page; it applies to every node. */
function storedLatencyRange(): number {
  try {
    return parseLatencyRange(window.localStorage.getItem(LATENCY_RANGE_KEY)) ?? DEFAULT_LATENCY_HOURS;
  } catch {
    return DEFAULT_LATENCY_HOURS;
  }
}

function storeLatencyRange(hours: number): void {
  try {
    window.localStorage.setItem(LATENCY_RANGE_KEY, String(hours));
  } catch {
  }
}

function clearLegacyNodeCache(): void {
  // Legacy persistent node lists could have been written by an earlier session.
  try {
    window.localStorage.removeItem('komari-btop-minimal:nodes:v1');
  } catch {
  }
}

function latencyTargets(state: ApplicationState, uuid: string): Map<string, string> {
  const series = state.route.type === 'detail' && !state.route.metric ? state.history?.series ?? [] : [];
  return resolveLatencyTargets(state.tasks, state.tasksReady, uuid, series);
}

function allTaskIds(state: ApplicationState, uuid: string): string[] {
  return [...latencyTargets(state, uuid).keys()];
}

export function startApp(root: HTMLElement): () => void {
  const migratedPath = legacyRoutePath(window.location.hash);
  if (migratedPath !== null) {
    window.history.replaceState(null, '', migratedPath);
  }
  root.innerHTML = '<div class="terminal"><header class="header"><div><span class="prompt" data-role="site-name">Komari</span>:~$ <button class="search-toggle" type="button" aria-label="Search nodes">nodes</button></div><div class="header-tools"><div class="header-right" data-role="last-update">last update: --</div></div><div class="header-live" data-role="live-status" aria-live="polite" aria-atomic="true"></div></header><main data-role="page"></main></div>';
  const page = root.querySelector<HTMLElement>('[data-role="page"]');
  const timestamp = root.querySelector<HTMLElement>('[data-role="last-update"]');
  const siteName = root.querySelector<HTMLElement>('[data-role="site-name"]');
  const liveStatus = root.querySelector<HTMLElement>('[data-role="live-status"]');
  if (!page || !timestamp || !siteName || !liveStatus) {
    throw new Error('Missing application shell elements');
  }

  const accessMessage = document.createElement('div');
  accessMessage.className = 'empty-state';
  const accessText = document.createElement('span');
  accessText.setAttribute('role', 'status');
  const accessRetry = document.createElement('button');
  accessRetry.type = 'button';
  accessRetry.className = 'retry';
  accessMessage.append(accessText, ' ', accessRetry);

  const chinese = /^zh(?:-|$)/i.test(navigator.language);
  accessRetry.textContent = chinese ? '重新连接' : 'Reconnect';
  const startedAt = Date.now();
  clearLegacyNodeCache();

  const health = healthMonitor();
  const cursor: ChartCursor = { locked: null };
  let filter: Issue | null = null;
  let tasksAt = 0;
  const initialTitle = document.title;
  const updateTitle = () => {
    const nodes = state.nodes;
    const relevant = state.route.type === 'detail' ? [state.route.uuid] : nodes.map(n => n.uuid);
    const offline = relevant.filter(id => knownOnlineState.has(id) && !state.online.has(id)).length;
    const warnings = relevant.filter(id => issue(health.get(id))).length;
    const title = (offline + warnings ? `(${offline + warnings}) ` : '') + (siteNameLoaded ? siteName.textContent : initialTitle);
    if (document.title !== title) document.title = title;
  };
  const initialRoute = currentRoute();
  const state: ApplicationState = {
    nodes: [],
    reports: new Map(),
    online: new Set(),
    tasks: [],
    tasksReady: false,
    metadataStatus: 'loading',
    selectedGroup: 'all',
    lastUpdate: null,
    lastSnapshotTimestamp: null,
    liveConnection: 'connecting',
    route: initialRoute,
    routeKey: '',
    historyRange: storedLatencyRange(),
    history: null,
    displayedHistoryRange: null,
    historyStatus: 'loading',
    visibleTaskIds: null,
    statusFine: null,
    statusCoarse: null,
  };
  let metadataByUuid = new Map<string, NodeMetadata>();
  const knownOnlineState = new Set<string>();
  let accessRetryAt = 0;
  let siteNameLoaded = false;
  let siteController: AbortController | null = null;
  let tasksController: AbortController | null = null;
  let statusController: AbortController | null = null;
  let statusRequestId = 0;
  let statusRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  // Reuse only timestamps, with the same freshness limits as an open detail.
  const statusCache = new Map<string, { fine: number[]; coarse: number[]; fineAt: number; coarseAt: number }>();
  let metadataController: AbortController | null = null;
  let metadataRequestId = 0;
  let stopped = false;
  let liveSocket: ReturnType<typeof createLiveSocket> | null = null;
  let pingTasksRequest: Promise<PingTask[]> | null = null;
  const latencyColorRegistry: NodeLatencyColorRegistry = (() => {
    try {
      return parseLatencyColorRegistry(JSON.parse(window.sessionStorage.getItem('komari-btop-minimal:latency-colors:v1') ?? '[]'));
    } catch {
      return new Map();
    }
  })();

  let serializedColors: string | null = null;
  const persistLatencyColors = (): void => {
    try {
      const value = JSON.stringify(serializeLatencyColorRegistry(latencyColorRegistry));
      if (value === serializedColors) return;
      window.sessionStorage.setItem('komari-btop-minimal:latency-colors:v1', value);
      serializedColors = value;
    } catch {
    }
  };

  // Before the first snapshot nothing is known about liveness. Treating nodes as
  // online then renders neutral "--" placeholders instead of a red offline flash
  // over the node list; the status dot itself shows the pending state.
  const nodeState = (metadata: NodeMetadata): NodeState => {
    const live = knownOnlineState.has(metadata.uuid);
    const report = state.reports.get(metadata.uuid) ?? null;
    return {
      metadata,
      health: health.get(metadata.uuid),
      live,
      online: !live || state.online.has(metadata.uuid),
      report,
      lastReportAt: report?.updatedAt ?? null,
    };
  };
  const getNodeStates = (): NodeState[] => state.nodes.map(nodeState);
  const getCurrentNode = (): NodeState | null => {
    if (state.route.type !== 'detail') return null;
    const metadata = metadataByUuid.get(state.route.uuid);
    return metadata ? nodeState(metadata) : null;
  };

  let outageHistory = createOutageHistory();
  const getStatusView = (node: NodeState | null): StatusView => {
    const now = Date.now();
    const input = {
      fineTimes: state.statusFine,
      coarseTimes: state.statusCoarse,
      now,
      online: node?.online ?? false,
      lastReportAt: node?.lastReportAt ?? null,
      createdAt: node?.metadata.createdAt ?? null,
    };
    const outages = node && state.statusCoarse !== null ? outageHistory(input) : null;
    return {
      outages,
      now,
    };
  };

  const updateCore = (redrawOutages = false): void => {
    const core = page.querySelector<HTMLElement>('.detail-core');
    if (!core || state.route.type !== 'detail') return;
    const node = getCurrentNode();
    const view = getStatusView(node);
    updateDetailCore(core, node, view);
    if (redrawOutages) {
      page.querySelectorAll<HTMLElement>('.chart-container').forEach((chart) => setChartOffline(chart, view.outages ?? []));
    }
  };

  // Records arrive after the chart, so only its offline bands and the status need to change.
  const applyOutages = (): void => updateCore(true);

  const clearStatusRefresh = (): void => {
    if (statusRefreshTimer !== null) {
      clearTimeout(statusRefreshTimer);
      statusRefreshTimer = null;
    }
  };

  const scheduleStatusRefresh = (uuid: string, delay: number): void => {
    clearStatusRefresh();
    statusRefreshTimer = setTimeout(() => loadStatusRecords(uuid), delay);
  };

  /**
   * Loads the record times behind the outage list and chart offline bands:
   * per-minute data for the last 6h every call, five-minute data for 24h at
   * most every 10 minutes.
   */
  const loadStatusRecords = (uuid: string): void => {
    if (stopped || state.metadataStatus !== 'ready' || !metadataByUuid.has(uuid)) return;
    clearStatusRefresh();
    statusController?.abort();
    const requestId = ++statusRequestId;
    const cached = statusCache.get(uuid);
    const now = Date.now();
    const refreshCoarse = !cached || now - cached.coarseAt >= 600_000;
    if (cached && !refreshCoarse && now - cached.fineAt < 120_000) {
      state.statusFine = cached.fine;
      state.statusCoarse = cached.coarse;
      scheduleStatusRefresh(uuid, 120_000 - (now - cached.fineAt));
      return;
    }
    const controller = new AbortController();
    statusController = controller;
    void Promise.all([
      fetchLoadRecordTimes(uuid, STATUS_FINE_HOURS, controller.signal),
      refreshCoarse ? fetchLoadRecordTimes(uuid, STATUS_HISTORY_HOURS, controller.signal) : Promise.resolve(cached.coarse),
    ]).then(([fine, coarse]) => {
      if (stopped || requestId !== statusRequestId || state.route.type !== 'detail' || state.route.uuid !== uuid) {
        return;
      }
      const at = Date.now();
      statusCache.delete(uuid);
      statusCache.set(uuid, { fine, coarse, fineAt: at, coarseAt: refreshCoarse ? at : cached.coarseAt });
      if (statusCache.size > 8) statusCache.delete(statusCache.keys().next().value!);
      state.statusFine = fine;
      state.statusCoarse = coarse;
      applyOutages();
      scheduleStatusRefresh(uuid, 120_000);
    }).catch((error: unknown) => {
      const aborted = error instanceof DOMException && error.name === 'AbortError';
      if (stopped || requestId !== statusRequestId || aborted) {
        return;
      }
      if (recheckAccess(error)) return;
      scheduleStatusRefresh(uuid, 60_000);
    }).finally(() => {
      if (statusController === controller) {
        statusController = null;
      }
    });
  };

  const announce = (message: string): void => {
    liveStatus.textContent = message;
  };

  let formattedUpdateAt: number | null | undefined;
  let formattedUpdate = '';
  const updateTimestamp = (): void => {
    if (formattedUpdateAt !== state.lastUpdate) {
      formattedUpdateAt = state.lastUpdate;
      formattedUpdate = formatRefreshTime(formattedUpdateAt);
    }
    const age = Date.now() - (state.lastUpdate ?? startedAt);
    const stale = state.metadataStatus === 'ready' && age >= LIVE_STALE_MS;
    const seconds = Math.floor(age / 1000);
    const staleLabel = state.lastUpdate === null
      ? (chinese ? '等待实时数据' : 'waiting for live data')
      : (chinese ? `数据已过期 · ${seconds} 秒前` : `data stale · ${seconds}s ago`);
    updateText(timestamp, stale ? staleLabel : formattedUpdate);
    timestamp.classList.toggle('is-stale', stale);
    if (stale && !wasStale) {
      announce(staleLabel);
    } else if (!stale && wasStale && state.lastUpdate !== null) {
      announce(chinese ? '实时数据已恢复' : 'live data restored');
    }
    wasStale = stale;
  };
  let wasStale = false;

  const updateLiveConnection = (status: LiveSocketStatus): void => {
    const previous = state.liveConnection;
    state.liveConnection = status;
    if (!stopped && state.metadataStatus === 'ready' && status === 'reconnecting' && previous !== 'reconnecting') {
      announce('reconnecting live telemetry');
      void refreshMetadata();
    }
  };

  const recheckAccess = (error: unknown): boolean => {
    if (stopped || !isAccessDenied(error)) return false;
    metadataController?.abort();
    metadataController = null;
    metadataRequestId += 1;
    state.metadataStatus = 'denied';
    clearSessionData();
    render();
    return true;
  };

  const loadSiteName = async (): Promise<void> => {
    if (siteNameLoaded || siteController) return;
    const controller = new AbortController();
    siteController = controller;
    try {
      const settings = await fetchPublicSettings(controller.signal);
      if (!controller.signal.aborted && !stopped) {
        siteName.textContent = settings.siteName;
        siteNameLoaded = true;
        updateTitle();
      }
    } catch {
    } finally {
      if (siteController === controller) siteController = null;
    }
  };

  const nodeHandlers = {
    onIssue: (id: Issue) => {
      filter = filter === id ? null : id;
      render();
    },
    onGroupSelect: (group: string) => {
      filter = null;
      state.selectedGroup = group;
      render();
    },
    onNodeSelect: (uuid: string) => {
      navigate({ type: 'detail', uuid });
    },
    // Hovering a node name warms what its detail page needs first.
    onNodeIntent: (uuid: string) => {
      if (stopped || history.pending() || state.metadataStatus !== 'ready' || !metadataByUuid.has(uuid)) return;
      const hours = state.route.type === 'detail' ? state.historyRange : storedLatencyRange();
      const metric = state.route.type === 'detail' ? state.route.metric ?? 'latency' : 'latency';
      history.prefetch(metric, uuid, hours);
      if (metric === 'latency') void ensurePingTasks();
    },
  };

  const ensurePingTasks = (): Promise<PingTask[]> => {
    if (state.tasksReady && Date.now() - tasksAt < TASK_TTL) {
      return Promise.resolve(state.tasks);
    }
    if (pingTasksRequest !== null) {
      return pingTasksRequest;
    }
    const controller = new AbortController();
    tasksController = controller;
    const request = fetchPingTasks(controller.signal).then((tasks) => {
      if (!stopped && pingTasksRequest === request) {
        tasksAt = Date.now();
        const changed = !state.tasksReady || JSON.stringify(tasks) !== JSON.stringify(state.tasks);
        state.tasks = tasks;
        state.tasksReady = true;
        if (changed && state.route.type === 'detail' && !state.route.metric) {
          render();
        }
      }
      return tasks;
    }).catch((error: unknown) => {
      if (pingTasksRequest === request) {
        if (recheckAccess(error)) return [];
        if (!stopped && state.route.type === 'detail') {
          announce('latency targets unavailable; retrying when needed');
        }
      }
      return [];
    }).finally(() => {
      if (pingTasksRequest === request) {
        pingTasksRequest = null;
        tasksController = null;
      }
    });
    pingTasksRequest = request;
    return request;
  };

  const selectMetric = (metric: HistoryMetric) => {
    if (state.route.type !== 'detail' || metric === (state.route.metric ?? 'latency')) return;
    navigate({ ...state.route, metric: metric === 'latency' ? undefined : metric });
  };

  const selectRange = (hours: number) => {
    if (state.route.type !== 'detail' || state.historyRange === hours) return;
    state.historyRange = hours;
    storeLatencyRange(hours);
    loadHistory(state.route.uuid, state.route.metric ?? 'latency', hours);
  };

  const render = (): void => {
    state.route = currentRoute();
    shortcuts.sync();
    updateTimestamp();
    if (stopped || state.metadataStatus === 'loading') return;
    if (state.metadataStatus === 'denied') {
      const message = document.createElement('div');
      message.className = 'empty-state danger';
      message.setAttribute('role', 'alert');
      message.textContent = chinese ? '请登录，或获取新的分享链接。当前分享可能已失效。'
        : 'Sign in or get a new share link. Your current link may have expired.';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'retry';
      retry.textContent = chinese ? '重试' : 'retry';
      retry.addEventListener('click', () => void refreshMetadata(true));
      message.append(' ', retry);
      page.replaceChildren(message);
      return;
    }
    if (state.route.type === 'nodes') {
      const nodes = getNodeStates();
      if (filter && !nodes.some(n => filter === 'offline' ? n.live && !n.online : issue(n.health))) filter = null;
      renderNodeList(page, nodes, state.selectedGroup, nodeHandlers, shortcuts.term(), filter);
      return;
    }

    const ids = state.route.metric ? [] : allTaskIds(state, state.route.uuid);
    let visible = state.visibleTaskIds === null
      ? ids
      : state.visibleTaskIds.filter((id) => ids.includes(id));
    if (state.visibleTaskIds !== null && visible.length === 0) {
      state.visibleTaskIds = null;
      visible = ids;
    }
    const detailRoute = state.route;
    const colorAssignments = detailRoute.metric ? new Map<string, string>()
      : reconcileLatencyColors(latencyColorRegistry, detailRoute.uuid, ids);
    if (!detailRoute.metric) {
      persistLatencyColors();
    }
    const node = getCurrentNode();
    renderDetailView(page, {
      cursor,
      node,
      status: getStatusView(node),
      metric: detailRoute.metric ?? 'latency',
      targets: latencyTargets(state, detailRoute.uuid),
      probeIntervals: new Map(state.tasks.filter((task) => task.interval > 0).map((task) => [task.id, task.interval])),
      history: state.history,
      historyState: state.historyStatus,
      historyRange: state.historyRange,
      displayedHistoryRange: state.displayedHistoryRange,
      visibleTaskIds: visible,
      colorAssignments,
      handlers: {
        onBack: () => {
          navigate({ type: 'nodes' });
        },
        onMetricChange: selectMetric,
        onRangeChange: selectRange,
        onHistoryRetry: () => {
          loadHistory(detailRoute.uuid, detailRoute.metric ?? 'latency', state.historyRange, true);
        },
        onTaskToggle: (taskId) => {
          const currentIds = allTaskIds(state, detailRoute.uuid);
          const currentVisible = state.visibleTaskIds === null ? currentIds : state.visibleTaskIds;
          state.visibleTaskIds = toggleVisibleTasks(currentIds, currentVisible, taskId);
          render();
        },
      },
    });
  };

  const history = createHistoryController(state, {
    allowed: uuid => !stopped && state.metadataStatus === 'ready' && metadataByUuid.has(uuid),
    render, recheckAccess,
  });
  const { loadHistory, cancelHistory } = history;

  const loadRouteHistory = (route: Extract<Route, { type: 'detail' }>): void => {
    if (!route.metric) {
      void ensurePingTasks();
    }
    loadHistory(route.uuid, route.metric ?? 'latency', state.historyRange);
  };

  const startDetailLoads = (route: Extract<Route, { type: 'detail' }>): void => {
    if (!metadataByUuid.has(route.uuid)) return;
    if (!statusController && statusRefreshTimer === null) loadStatusRecords(route.uuid);
    loadRouteHistory(route);
  };

  // Node switcher on detail pages: the node name toggles it under the name, and a
  // double click anywhere outside controls and charts opens it at the pointer.
  let switcher: HTMLElement | null = null;

  const closeSwitcher = (refocus = false): void => {
    if (!switcher) {
      return;
    }
    releaseFlags(switcher);
    switcher.remove();
    switcher = null;
    const trigger = page.querySelector<HTMLButtonElement>('[data-role="node-switch"]');
    trigger?.setAttribute('aria-expanded', 'false');
    if (refocus) {
      trigger?.focus();
    }
  };

  /** Opens the list with its top-left at a viewport point, flipping above it near the bottom edge. */
  const openSwitcher = (clientX: number, clientY: number): HTMLElement | null => {
    if (stopped || state.metadataStatus !== 'ready' || state.route.type !== 'detail') return null;
    closeSwitcher();
    const currentUuid = state.route.uuid;
    const list = renderNodeSwitcher(getNodeStates(), currentUuid, {
      onSelect: (uuid) => {
        closeSwitcher();
        if (uuid !== currentUuid) {
          if (state.route.type === 'detail') navigate({ ...state.route, uuid });
        }
      },
      onIntent: nodeHandlers.onNodeIntent,
    });
    page.append(list);
    switcher = list;
    liveSocket?.request();
    const bounds = page.getBoundingClientRect();
    const top = clientY + list.offsetHeight <= window.innerHeight - 8 ? clientY : clientY - list.offsetHeight;
    list.style.left = `${Math.max(0, Math.min(clientX - bounds.left, page.clientWidth - list.offsetWidth))}px`;
    list.style.top = `${Math.max(0, top - bounds.top)}px`;
    page.querySelector('[data-role="node-switch"]')?.setAttribute('aria-expanded', 'true');
    return list;
  };

  const handlePageClick = (event: MouseEvent): void => {
    const trigger = event.target instanceof Element ? event.target.closest('[data-role="node-switch"]') : null;
    if (!trigger) {
      return;
    }
    if (switcher) {
      closeSwitcher();
      return;
    }
    const anchor = trigger.getBoundingClientRect();
    const list = openSwitcher(anchor.left, anchor.bottom + 6);
    // Opened from the keyboard: move focus into the list.
    if (event.detail === 0) {
      list?.querySelector<HTMLElement>('.is-current')?.focus();
    }
  };

  const isBlankDetailSpot = (target: EventTarget | null): boolean => state.route.type === 'detail'
    && target instanceof Element
    && !target.closest('button, a, input, select, .chart-container, .node-switcher');

  const handlePageMouseDown = (event: MouseEvent): void => {
    // Keep the double click from selecting a word.
    if (event.detail > 1 && isBlankDetailSpot(event.target)) {
      event.preventDefault();
    }
  };

  const handlePageDoubleClick = (event: MouseEvent): void => {
    if (isBlankDetailSpot(event.target)) {
      window.getSelection()?.removeAllRanges();
      openSwitcher(event.clientX, event.clientY);
    }
  };

  const handleMetricPointerDown = (event: PointerEvent): void => {
    dismissMetricMenuOutside(page, event.target);
  };

  const handleDocumentMouseDown = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target : null;
    if (switcher && !switcher.contains(target) && !target?.closest('[data-role="node-switch"]')) {
      closeSwitcher();
    }
  };

  const shortcuts = installShortcuts(root, {
    ready: () => state.metadataStatus === 'ready',
    route: () => state.route,
    menu: () => switcher,
    closeMenu: () => closeSwitcher(true),
    cursor,
    render,
    selectMetric,
    selectRange,
    hours: () => state.historyRange,
    back: () => navigate({ type: 'nodes' }),
    switchBy: delta => {
      const route = state.route;
      if (route.type !== 'detail') return;
      const index = state.nodes.findIndex(n => n.uuid === route.uuid);
      const next = state.nodes[index + delta];
      if (next) navigate({ ...route, uuid: next.uuid });
    },
  });

  const syncRoute = (): void => {
    const route = currentRoute();
    const key = routeKey(route);
    if (key === state.routeKey) {
      return;
    }
    closeSwitcher();
    const previousRoute = state.route;
    if (previousRoute.type === 'nodes' && route.type === 'detail') shortcuts.leave(route.uuid);
    cursor.release = undefined;
    if (route.type === 'nodes') cursor.locked = null;
    state.route = route;
    updateTitle();
    state.routeKey = key;
    if (route.type === 'detail' && previousRoute.type === 'nodes') {
      state.historyRange = storedLatencyRange();
    }
    if (route.type === 'nodes' || (route.type === 'detail' && !metadataByUuid.has(route.uuid))) cancelHistory();
    if (route.type !== previousRoute.type || (route.type === 'detail' && previousRoute.type === 'detail' && route.uuid !== previousRoute.uuid)) {
      liveSocket?.request();
    }
    state.history = null;
    state.displayedHistoryRange = null;
    state.historyStatus = 'loading';
    if (route.type === 'detail' && previousRoute.type === 'detail' && route.uuid === previousRoute.uuid) {
      if (state.metadataStatus === 'ready' && metadataByUuid.has(route.uuid)) {
        loadRouteHistory(route);
      } else {
        render();
      }
      return;
    }
    state.visibleTaskIds = null;
    clearStatusRefresh();
    statusController?.abort();
    statusRequestId += 1;
    statusController = null;
    state.statusFine = null;
    state.statusCoarse = null;
    outageHistory = createOutageHistory();
    if (route.type === 'detail' && state.metadataStatus === 'ready') {
      startDetailLoads(route);
    }
    render();
    if (route.type === 'nodes') shortcuts.restore();
  };

  const clearSessionData = (): void => {
    clearLegacyNodeCache();
    closeSwitcher();
    stopLiveSocket();
    state.nodes = [];
    latencyColorRegistry.clear();
    persistLatencyColors();
    metadataByUuid.clear();
    knownOnlineState.clear();
    health.clear();
    filter = null;
    state.selectedGroup = 'all';
    shortcuts.reset();
    clearFlags();
    cursor.locked = null;
    cursor.release = undefined;
    updateTitle();
    state.online.clear();
    state.reports.clear();
    state.lastUpdate = null;
    state.lastSnapshotTimestamp = null;
    state.tasks = [];
    state.tasksReady = false;
    tasksController?.abort();
    tasksController = null;
    pingTasksRequest = null;
    history.clear();
    statusCache.clear();
    state.history = null;
    state.displayedHistoryRange = null;
    state.historyStatus = 'loading';
    state.visibleTaskIds = null;
    clearStatusRefresh();
    statusController?.abort();
    statusRequestId += 1;
    statusController = null;
    state.statusFine = null;
    state.statusCoarse = null;
    outageHistory = createOutageHistory();
    liveStatus.textContent = '';
  };

  const requestedNode = (): string | undefined =>
    state.route.type === 'detail' && !switcher && metadataByUuid.has(state.route.uuid) ? state.route.uuid : undefined;

  const startLiveSocket = (): void => {
    if (liveSocket) return;
    liveSocket = createLiveSocket({
      scope: 'all',
      nodeUuid: requestedNode,
      onSnapshot: applySnapshot,
      onStatusChange: updateLiveConnection,
    });
  };

  const refreshMetadata = async (immediate = false): Promise<void> => {
    if (stopped || metadataController) return;
    if (state.metadataStatus === 'loading') {
      if (!immediate && Date.now() < accessRetryAt) return;
      showStartupStatus('loading');
    }
    const controller = new AbortController();
    metadataController = controller;
    const requestId = ++metadataRequestId;
    try {
      const nodes = await fetchNodeMetadata(controller.signal);
      if (stopped || requestId !== metadataRequestId) return;
      const initialAccess = state.metadataStatus !== 'ready';
      const changed = JSON.stringify(state.nodes) !== JSON.stringify(nodes);
      if (initialAccess || changed) {
        const allowed = new Set(nodes.map(({ uuid }) => uuid));
        for (const uuid of latencyColorRegistry.keys()) {
          if (!allowed.has(uuid)) latencyColorRegistry.delete(uuid);
        }
        persistLatencyColors();
      }
      if (changed) {
        const nextMetadata = new Map(nodes.map((node) => [node.uuid, node]));
        const removed = state.nodes.some(({ uuid }) => !nextMetadata.has(uuid));
        if (removed) {
          for (const uuid of metadataByUuid.keys()) {
            if (nextMetadata.has(uuid)) continue;
            state.reports.delete(uuid);
            state.online.delete(uuid);
            knownOnlineState.delete(uuid);
            health.remove(uuid);
          }
          state.lastSnapshotTimestamp = null;
          history.clear();
          statusCache.clear();
          if (state.route.type === 'detail' && !nextMetadata.has(state.route.uuid)) {
            closeSwitcher();
            clearStatusRefresh();
            statusRequestId += 1;
            statusController?.abort();
            statusController = null;
            state.history = null;
            state.statusFine = null;
            state.statusCoarse = null;
            outageHistory = createOutageHistory();
            state.displayedHistoryRange = null;
          }
        }
        state.nodes = nodes;
        updateTitle();
        metadataByUuid = nextMetadata;
        if (switcher) updateNodeSwitcher(switcher, getNodeStates());
        if (state.selectedGroup !== 'all' && !nodes.some((node) => node.group.trim() === state.selectedGroup)) {
          state.selectedGroup = 'all';
        }
      }
      state.metadataStatus = 'ready';
      if (initialAccess || changed) render();
      startLiveSocket();
      if ((initialAccess || changed) && state.route.type === 'detail') startDetailLoads(state.route);
    } catch (error: unknown) {
      if (stopped || requestId !== metadataRequestId || recheckAccess(error)) return;
      if (state.metadataStatus === 'loading') {
        accessRetryAt = Date.now() + LIVE_REFRESH_MS;
        showStartupStatus('retrying');
      }
    } finally {
      if (metadataController === controller) metadataController = null;
    }
  };

  const applySnapshot = (snapshot: LiveSnapshot, uuid: string | undefined): void => {
    if (stopped || state.metadataStatus !== 'ready') return;
    const changedUuids = new Set<string>();
    let onlineChangedUuids: Set<string>;
    const hadSnapshot = state.lastUpdate !== null;
    const firstObservation = uuid ? !knownOnlineState.has(uuid) : knownOnlineState.size < state.nodes.length;

    if (uuid) {
      if (!metadataByUuid.has(uuid)) return;
      const previous = state.reports.get(uuid);
      const next = Object.hasOwn(snapshot.data, uuid) ? snapshot.data[uuid] : undefined;
      if (previous?.updatedAt != null && next?.updatedAt != null && next.updatedAt < previous.updatedAt) return;
      const isOnline = snapshot.online.includes(uuid);
      onlineChangedUuids = new Set();
      if (knownOnlineState.has(uuid) && state.online.has(uuid) !== isOnline) onlineChangedUuids.add(uuid);
      if (liveReportChanged(previous, next) || !knownOnlineState.has(uuid) || onlineChangedUuids.size > 0) {
        changedUuids.add(uuid);
      }
      if (isOnline) state.online.add(uuid);
      else state.online.delete(uuid);
      if (next) state.reports.set(uuid, next);
      // Keep the last report of an offline node for its traffic totals and outage start.
      knownOnlineState.add(uuid);
    } else {
      const authorizedSnapshot = {
        online: snapshot.online.filter((id) => metadataByUuid.has(id)),
        data: Object.fromEntries(Object.entries(snapshot.data).filter(([id]) => metadataByUuid.has(id))),
      };
      const reconciled = reconcileLiveSnapshot(state.online, state.reports, authorizedSnapshot, state.lastSnapshotTimestamp);
      if (!reconciled) return;
      state.online = reconciled.online;
      state.reports = reconciled.reports;
      state.lastSnapshotTimestamp = reconciled.latestTimestamp ?? state.lastSnapshotTimestamp;
      onlineChangedUuids = reconciled.onlineChangedUuids;
      for (const id of reconciled.changedUuids) changedUuids.add(id);
      for (const { uuid: id } of state.nodes) {
        if (!knownOnlineState.has(id)) {
          onlineChangedUuids.delete(id);
          changedUuids.add(id);
          knownOnlineState.add(id);
        }
      }
    }

    const now = Date.now();
    for (const id of onlineChangedUuids) statusCache.delete(id);
    let issuesChanged = onlineChangedUuids.size > 0 || firstObservation;
    for (const node of uuid ? [metadataByUuid.get(uuid)!] : state.nodes) {
      const id = node.uuid;
      const report = Object.hasOwn(snapshot.data, id) ? snapshot.data[id] : undefined;
      if (health.observe(node, report, state.online.has(id), now)) {
        changedUuids.add(id);
        issuesChanged = true;
      }
    }
    if (issuesChanged) updateTitle();
    if (switcher) updateNodeSwitcher(switcher, getNodeStates());
    state.lastUpdate = now;
    updateTimestamp();
    const route = state.route;
    if (hadSnapshot && onlineChangedUuids.size > 0) {
      const changed = route.type === 'detail'
        ? onlineChangedUuids.has(route.uuid) ? route.uuid : null
        : onlineChangedUuids.size === 1 ? [...onlineChangedUuids][0]! : null;
      if (changed) {
        announce(`${metadataByUuid.get(changed)?.name ?? 'node'} is ${state.online.has(changed) ? 'online' : 'offline'}`);
      } else if (route.type === 'nodes') {
        announce(`${onlineChangedUuids.size} node availability changes`);
      }
    }
    if (route.type === 'detail') {
      if (!changedUuids.has(route.uuid)) return;
      if (onlineChangedUuids.has(route.uuid)) {
        applyOutages();
        statusRequestId += 1;
        statusController?.abort();
        statusController = null;
        scheduleStatusRefresh(route.uuid, 75_000);
      } else {
        updateCore();
      }
    } else {
      if (issuesChanged) {
        render();
        return;
      }
      const changed = [...changedUuids].flatMap((id) => {
        const metadata = metadataByUuid.get(id);
        return metadata ? [nodeState(metadata)] : [];
      });
      updateNodeRows(page, changed, changedUuids);
    }
  };

  const showStartupStatus = (phase: 'loading' | 'retrying'): void => {
    if (state.metadataStatus !== 'loading') return;
    if (page.firstElementChild !== accessMessage) page.replaceChildren(accessMessage);
    accessRetry.hidden = phase === 'loading';
    const message = phase === 'retrying'
      ? (chinese ? '暂时无法连接，正在重试。' : 'Unable to connect. Retrying.')
      : (chinese ? '正在加载节点…' : 'Loading nodes…');
    if (accessText.textContent !== message) accessText.textContent = message;
  };

  const stopLiveSocket = (): void => {
    liveSocket?.stop();
    liveSocket = null;
  };

  const cancelPendingRequests = (): void => {
    cancelHistory();
    clearStatusRefresh();
    statusRequestId += 1;
    statusController?.abort();
    statusController = null;
    metadataRequestId += 1;
    metadataController?.abort();
    metadataController = null;
    tasksController?.abort();
    tasksController = null;
    pingTasksRequest = null;
    siteController?.abort();
    siteController = null;
  };

  const tick = (): void => {
    if (state.metadataStatus === 'loading') {
      void refreshMetadata();
      return;
    }
    if (state.metadataStatus !== 'ready') return;
    liveSocket?.request();
    if (state.route.type === 'detail' && !state.online.has(state.route.uuid)) updateCore();
  };

  const handleRouteChange = (): void => {
    const migratedPath = legacyRoutePath(window.location.hash);
    if (migratedPath !== null) {
      window.history.replaceState(null, '', migratedPath);
    }
    syncRoute();
  };

  window.addEventListener('popstate', handleRouteChange);
  window.addEventListener('hashchange', handleRouteChange);
  page.addEventListener('click', handlePageClick);
  document.addEventListener('mousedown', handlePageMouseDown);
  document.addEventListener('dblclick', handlePageDoubleClick);
  document.addEventListener('pointerdown', handleMetricPointerDown);
  document.addEventListener('mousedown', handleDocumentMouseDown);

  const retryAccess = (): void => { void refreshMetadata(true); };
  accessRetry.addEventListener('click', retryAccess);
  state.routeKey = routeKey(state.route);
  void loadSiteName();
  void refreshMetadata();
  const refreshTimer = setInterval(tick, LIVE_REFRESH_MS);
  const timestampTimer = setInterval(updateTimestamp, 1000);
  const metadataTimer = setInterval(() => {
    history.prune();
    for (const [uuid, entry] of statusCache) {
      if (Date.now() - entry.coarseAt >= 600_000) statusCache.delete(uuid);
    }
    void refreshMetadata();
    if (state.metadataStatus === 'ready' && state.route.type === 'detail' && !state.route.metric) void ensurePingTasks();
  }, METADATA_REFRESH_MS);

  return () => {
    stopped = true;
    clearInterval(refreshTimer);
    clearInterval(timestampTimer);
    clearInterval(metadataTimer);
    cancelPendingRequests();
    stopLiveSocket();
    accessRetry.removeEventListener('click', retryAccess);
    window.removeEventListener('popstate', handleRouteChange);
    window.removeEventListener('hashchange', handleRouteChange);
    page.removeEventListener('click', handlePageClick);
    document.removeEventListener('mousedown', handlePageMouseDown);
    document.removeEventListener('dblclick', handlePageDoubleClick);
    document.removeEventListener('pointerdown', handleMetricPointerDown);
    document.removeEventListener('mousedown', handleDocumentMouseDown);
    shortcuts.dispose();
    clearFlags();
    document.title = initialTitle;
  };
}

