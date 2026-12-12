import { rangeStats } from '../history';
import type { ChartCursor } from './chart';
import { updateClass, updateText } from './dom';
import { formatBytes, formatLoss, formatPercent, formatSpeed, lossTone, networkTone } from '../format';
import type { HistoryMetric, LatencyQuery, NodeState } from '../domain';
import { LATENCY_RANGES, latencyStats } from '../latency';
import type { LatencyColorAssignment } from '../latencyColors';
import { normalizeRegionCode, regionFlagUrl } from '../region';
import { createTrafficCell } from './traffic';
import { createMetricMenu } from './metricMenu';
import { renderLatencyChart, setChartOffline } from './chart';
import { renderStatusButton, renderStatusPanel, type StatusView } from './status';

export type DetailHandlers = {
  onBack: () => void;
  onRangeChange: (hours: number) => void;
  onHistoryRetry: () => void;
  onMetricChange: (metric: HistoryMetric) => void;
  onTaskToggle: (taskId: string) => void;
};

export type DetailOptions = {
  node: NodeState | null;
  cursor: ChartCursor;
  status: StatusView;
  targets: ReadonlyMap<string, string>;
  metric: HistoryMetric;
  probeIntervals: ReadonlyMap<string, number>;
  history: LatencyQuery | null;
  historyState: 'loading' | 'ready' | 'error';
  historyRange: number;
  displayedHistoryRange: number | null;
  visibleTaskIds: string[];
  colorAssignments: LatencyColorAssignment;
  handlers: DetailHandlers;
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  return node;
}

/** Keep the node switcher trigger mounted while its name or flag changes. */
function updateDetailName(container: HTMLElement, node: NodeState | null): void {
  const key = node ? JSON.stringify([node.metadata.uuid, node.metadata.region, node.metadata.name]) : '';
  if (container.dataset.key === key) return;
  container.dataset.key = key;
  if (!node) {
    container.replaceChildren();
    return;
  }

  let button = container.querySelector<HTMLButtonElement>('.detail-switch');
  if (!button) {
    button = element('button', 'detail-switch');
    button.type = 'button';
    button.dataset.role = 'node-switch';
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    const name = element('span', 'detail-name-text');
    const caret = element('span', 'detail-switch-caret');
    caret.textContent = '▾';
    caret.setAttribute('aria-hidden', 'true');
    button.append(name, caret);
    container.replaceChildren(button);
  }
  const name = button.querySelector<HTMLElement>('.detail-name-text')!;
  updateText(name, node.metadata.name);
  const code = normalizeRegionCode(node.metadata.region);
  const flag = button.querySelector<HTMLImageElement>('.detail-flag');
  if ((flag?.title ?? '') === code) return;
  flag?.remove();
  if (!code) return;
  const region = element('img', 'detail-flag');
  region.src = regionFlagUrl(code);
  region.alt = `${code} flag`;
  region.title = code;
  region.addEventListener('error', () => {
    if (region.dataset.fallback === 'true') return;
    region.dataset.fallback = 'true';
    region.src = regionFlagUrl('');
  });
  name.before(region);
}

function createMetricRow() {
  const row = element('div', 'metric-row');
  const cpu = element('div', 'metric metric-cpu');
  cpu.dataset.mobileLabel = 'CPU';

  const memory = element('div', 'metric metric-mem');
  memory.dataset.mobileLabel = 'MEM';
  const disk = element('div', 'metric metric-disk');
  disk.dataset.mobileLabel = 'DISK';
  const network = element('div', 'metric metric-network');
  network.dataset.mobileLabel = 'NETWORK';
  const directions = (['down', 'up'] as const).map((direction) => {
    const item = element('span', 'direction');
    const arrow = element('span', 'direction-arrow');
    arrow.textContent = direction === 'down' ? '↓' : '↑';
    const text = element('span', 'direction-value');
    item.append(arrow, text);
    network.append(item);
    return { direction, item, text };
  });
  const traffic = createTrafficCell('metric metric-traffic traffic');
  row.append(cpu, memory, disk, network, traffic.cell);

  return {
    row,
    update(node: NodeState): void {
      row.classList.toggle('stale', !!node.health?.stale);
      const report = node.report;
      const tone = (value: boolean, warning = false) => !node.online ? 'danger' : !value ? 'muted' : warning ? 'warn' : 'ok';
      updateClass(cpu, `metric metric-cpu ${tone(report?.cpuUsage != null, node.health?.cpu)}`);
      updateText(cpu, formatPercent(report?.cpuUsage));
      updateClass(memory, `metric metric-mem ${tone(!!report?.ram, node.health?.mem)}`);
      updateText(memory, report?.ram ? `${formatBytes(report.ram.used)} / ${formatBytes(report.ram.total)}` : '--');
      updateClass(disk, `metric metric-disk ${tone(!!report?.disk, node.health?.disk)}`);
      updateText(disk, report?.disk ? `${formatBytes(report.disk.used)} / ${formatBytes(report.disk.total)}` : '--');
      for (const { direction, item, text } of directions) {
        const value = report?.network?.[direction];
        updateClass(item, `direction ${tone(value != null, networkTone(value) === 'warning')}`);
        updateText(text, formatSpeed(value));
      }
      traffic.update(node);
    },
  };
}

const metricRows = new WeakMap<HTMLElement, ReturnType<typeof createMetricRow>>();

function renderCore(container: HTMLElement, node: NodeState | null, view: StatusView, handlers: DetailHandlers): void {
  const control = element('div', 'detail-control');
  const back = element('button', 'back');
  back.type = 'button';
  back.textContent = '← node list';
  back.addEventListener('click', handlers.onBack);
  const status = element('button');
  status.type = 'button';
  status.dataset.role = 'status';
  status.setAttribute('aria-describedby', 'status-history');
  renderStatusButton(status, node, view);
  const panel = element('div', 'status-panel');
  panel.id = 'status-history';
  panel.dataset.role = 'status-panel';
  panel.setAttribute('aria-label', 'status history');
  renderStatusPanel(panel, view);
  control.append(back, status, panel);

  const title = element('h1', 'detail-name');
  title.dataset.role = 'name';
  updateDetailName(title, node);

  const table = element('div', 'metric-table');
  const heading = element('div', 'metric-head');
  ['CPU', 'MEM', 'DISK', 'NETWORK', 'TRAFFIC'].forEach((label) => {
    const cell = element('div');
    cell.textContent = label;
    heading.append(cell);
  });
  const rowContainer = element('div', 'metric-row-container');
  table.append(heading, rowContainer);
  if (node) {
    const metrics = createMetricRow();
    metricRows.set(rowContainer, metrics);
    metrics.update(node);
    rowContainer.append(metrics.row);
  }
  container.replaceChildren(control, title, table);
}

export function updateDetailCore(container: HTMLElement, node: NodeState | null, view: StatusView): void {
  const status = container.querySelector<HTMLButtonElement>('[data-role="status"]');
  const panel = container.querySelector<HTMLElement>('[data-role="status-panel"]');
  const title = container.querySelector<HTMLElement>('[data-role="name"]');
  const row = container.querySelector<HTMLElement>('.metric-row-container');
  if (!status || !panel || !title || !row) {
    return;
  }
  renderStatusButton(status, node, view);
  renderStatusPanel(panel, view);
  updateDetailName(title, node);
  if (node) {
    metricRows.get(row)?.update(node);
  }
}

function createHistoryView(handlers: DetailHandlers) {
  const viewHandlers = { current: handlers };
  const section = element('section', 'latency');
  const heading = element('div', 'latency-heading');
  const controls = element('div', 'latency-left');
  const metricMenu = createMetricMenu(metric => viewHandlers.current.onMetricChange(metric));

  const ranges = element('div', 'range-set');
  ranges.setAttribute('role', 'group');
  ranges.setAttribute('aria-label', 'History range');
  const rangeButtons = LATENCY_RANGES.map((range) => {
    const button = element('button', 'range');
    button.type = 'button';
    button.textContent = range.label;
    button.addEventListener('click', () => viewHandlers.current.onRangeChange(range.hours));
    ranges.append(button);
    return { hours: range.hours, button };
  });
  controls.append(metricMenu.element, ranges);
  heading.append(controls);
  const notice = element('div', 'chart-message');
  const noticeLabel = element('span');
  const retry = element('button', 'retry');
  retry.type = 'button';
  retry.textContent = 'retry';
  retry.addEventListener('click', () => viewHandlers.current.onHistoryRetry());
  notice.append(noticeLabel);
  section.append(heading);
  return {
    viewHandlers, section, heading, metricMenu, rangeButtons, notice, noticeLabel, retry,
    query: null as LatencyQuery | null, key: '',
  };
}

const historyViews = new WeakMap<Element, ReturnType<typeof createHistoryView>>();

export function dismissMetricMenuOutside(container: HTMLElement, target: EventTarget | null): void {
  const section = container.firstElementChild;
  const view = section && historyViews.get(section);
  if (view && target instanceof Node && !view.metricMenu.element.contains(target)) {
    view.metricMenu.close();
  }
}

/** Everything besides the query object that shapes the chart. */
function historySignature(options: DetailOptions): string {
  return JSON.stringify([
    options.metric,
    options.displayedHistoryRange,
    options.visibleTaskIds,
    [...options.targets],
    [...options.probeIntervals],
    [...options.colorAssignments],
  ]);
}

function updateHistoryNotice(view: ReturnType<typeof createHistoryView>, options: DetailOptions): void {
  const partial = options.historyState === 'ready' && options.history?.missing?.length;
  if (options.historyState === 'ready' && !partial) {
    view.notice.remove();
    return;
  }
  const rangeLabel = (hours: number) => LATENCY_RANGES.find((range) => range.hours === hours)?.label ?? `${hours}h`;
  const requested = rangeLabel(options.historyRange);
  const failed = options.historyState === 'error';
  const role = failed ? 'alert' : 'status';
  const showing = options.displayedHistoryRange === null ? '' : ` · showing ${rangeLabel(options.displayedHistoryRange)}`;
  updateClass(view.notice, `chart-message ${failed ? 'danger' : 'muted'}`);
  if (view.noticeLabel.getAttribute('role') !== role) view.noticeLabel.setAttribute('role', role);
  updateText(view.noticeLabel, partial ? `unavailable · ${options.history?.missing?.join(' / ')}` : (failed ? `unable to load ${requested}` : `loading ${requested}`) + showing);
  if (failed && !view.retry.parentElement) view.notice.append(view.retry);
  if (!failed) view.retry.remove();
  if (!view.notice.parentElement) view.heading.after(view.notice);
}

export function renderDetailView(container: HTMLElement, options: DetailOptions): void {
  // Keep controls and chart mounted while refreshing the same node.
  const key = options.node?.metadata.uuid ?? '';
  let section = container.querySelector<HTMLElement>(':scope > section.detail');
  const existingCore = section?.querySelector<HTMLElement>(':scope > .detail-core') ?? null;
  const historyKey = historySignature(options);
  if (section && existingCore && existingCore.dataset.node === key) {
    updateDetailCore(existingCore, options.node, options.status);
  } else {
    section = element('section', 'detail');
    const core = element('div', 'detail-core');
    core.dataset.node = key;
    renderCore(core, options.node, options.status, options.handlers);
    section.append(core);
    container.replaceChildren(section);
  }

  if (!options.node) {
    section.querySelector(':scope > .empty-state')?.remove();
    const missing = element('div', 'empty-state danger');
    missing.textContent = 'node not found';
    section.append(missing);
    return;
  }

  let historyView = historyViews.get(section);
  if (!historyView) {
    historyView = createHistoryView(options.handlers);
    historyViews.set(section, historyView);
    section.append(historyView.section);
  }
  const { section: latencySection, heading, metricMenu, rangeButtons } = historyView;
  historyView.viewHandlers.current = options.handlers;
  // Keep the controls mounted across range changes and periodic chart refreshes.
  metricMenu.update(options.metric);
  for (const { hours, button } of rangeButtons) {
    const selected = options.historyRange === hours;
    const pressed = String(selected);
    if (button.getAttribute('aria-pressed') !== pressed) {
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', pressed);
    }
  }
  updateHistoryNotice(historyView, options);
  if (historyView.query === options.history && historyView.key === historyKey) {
    section.querySelectorAll<HTMLElement>('.chart-container').forEach((chart) => setChartOffline(chart, options.status.outages ?? []));
    return;
  }

  const resource = options.metric !== 'latency' ? options.metric : undefined;
  const taskLabels = resource === 'cpu' ? new Map([['cpu.usage', 'CPU usage']])
    : resource === 'mem' ? new Map([['memory.used', 'Memory used']])
    : resource === 'network' ? new Map([
      ['net.in.rate', '↓ DOWN'],
      ['net.out.rate', '↑ UP'],
    ]) : new Map(options.targets);
  const colors = resource ? new Map([
    ['cpu.usage', '#35f477'],
    ['memory.used', '#35f477'],
    ['net.in.rate', '#56aaff'],
    ['net.out.rate', '#ffc45b'],
  ]) : options.colorAssignments;
  const taskIds = [...taskLabels.keys()];

  const probes = heading.querySelector<HTMLElement>('.probe-set') ?? element('div', 'probe-set');
  const existing = new Map(Array.from(probes.children, el => [(el as HTMLElement).dataset.key, el as HTMLElement]));
  for (const [id, child] of existing) {
    if (!id || !taskIds.includes(id) || (child.tagName === 'BUTTON') === !!resource) {
      existing.delete(id);
      child.remove();
    }
  }
  probes.setAttribute('role', 'group');
  probes.setAttribute('aria-label', resource ? 'Chart series' : 'Visible latency targets');
  taskIds.forEach((taskId, index) => {
    const item = existing.get(taskId) ?? element(resource ? 'span' : 'button', 'probe');
    item.dataset.key = taskId;
    if (item !== probes.children[index]) probes.insertBefore(item, probes.children[index] ?? null);
    const line = options.history?.series.find(series => series.taskId === taskId);
    if (resource) {
      const stats = rangeStats(line?.points ?? []);
      const format = resource === 'cpu' ? (v: number) => `${Number(v.toFixed(1))}%`
        : resource === 'network' ? formatSpeed : formatBytes;
      const seconds = line?.intervalSeconds;
      const period = seconds && seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`;
      const peak = seconds ? `MAX ${period} AVG` : 'MAX';
      const mean = stats && resource !== 'network' ? `AVG ${format(stats.avg)}  ` : '';
      const summary = stats ? `${mean}${peak} ${format(stats.max)}` : '--';
      const swatch = element('span', 'probe-swatch');
      swatch.style.backgroundColor = colors.get(taskId) ?? '';
      swatch.setAttribute('aria-hidden', 'true');
      const value = element('span', 'probe-stat');
      value.textContent = summary;
      item.replaceChildren(swatch, taskLabels.get(taskId) ?? taskId, value);
      return;
    }
    const button = item as HTMLButtonElement;
    if (!existing.has(taskId)) {
      button.type = 'button';
      button.addEventListener('click', () => historyView.viewHandlers.current.onTaskToggle(taskId));
    }
    button.classList.toggle('active', options.visibleTaskIds.includes(taskId));
    button.replaceChildren();
    const dot = element('span', 'probe-swatch');
    dot.style.backgroundColor = colors.get(taskId) ?? '';
    dot.setAttribute('aria-hidden', 'true');
    button.append(dot);
    const label = element('span', 'probe-label');
    label.textContent = taskLabels.get(taskId) ?? taskId;
    button.append(label);
    // Range totals: mean of replied probes, ±jitter, loss.
    const stats = latencyStats(line?.points ?? []);
    if (stats.mean !== null) {
      const mean = element('span', 'probe-stat');
      mean.textContent = `${Math.round(stats.mean)}ms`;
      button.append(mean);
      if (stats.jitter !== null) {
        const jitter = element('span', 'probe-stat muted');
        jitter.textContent = `±${Math.round(stats.jitter)}`;
        button.append(jitter);
      }
    }
    if (stats.loss !== null) {
      const loss = element('span', `probe-stat ${lossTone(stats.loss)}`);
      loss.textContent = formatLoss(stats.loss);
      button.append(loss);
    }
    button.setAttribute('aria-pressed', String(options.visibleTaskIds.includes(taskId)));

  });
  if (!probes.parentElement) heading.append(probes);

  const chart = latencySection.querySelector<HTMLElement>('.chart-container') ?? element('div', 'chart-container');
  chart.dataset.role = resource ? 'resource-chart' : 'latency-chart';
  const displayedRange = options.displayedHistoryRange;
  if (displayedRange !== null && options.history) {
    renderLatencyChart(chart, {
      cursor: options.cursor,
      query: options.history,
      visibleTaskIds: resource ? taskIds : options.visibleTaskIds,
      colorAssignments: colors,
      labels: taskLabels,
      rangeHours: displayedRange,
      probeIntervals: options.probeIntervals,
      offline: options.status.outages ?? [],
      resource,
      laneTaskIds: taskIds,
    });
  } else {
    options.cursor.release = undefined;
    chart.replaceChildren();
  }
  if (!chart.parentElement) latencySection.append(chart);

  historyView.query = options.history;
  historyView.key = historyKey;
}

