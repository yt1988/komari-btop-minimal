import { updateText } from './dom';
import { formatBytes, formatLoss, formatSpeed } from '../format';
import type { LatencyQuery, LatencySeries, ResourceMetric } from '../domain';
import {
  buildLatencyRuns,
  createLatencyTimeFormatter,
  latencyCeiling,
  latencyTicks,
  latencyReadoutEntries,
} from '../latency';
import type { LatencyColorAssignment } from '../latencyColors';
import type { OfflineInterval } from '../statusHistory';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

function svgElement<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS(SVG_NAMESPACE, tag);
}

export type LatencyChartOptions = {
  query: LatencyQuery | null;
  cursor: ChartCursor;
  visibleTaskIds: string[];
  colorAssignments: LatencyColorAssignment;
  labels: Map<string, string>;
  rangeHours: number;
  resource?: ResourceMetric;
  probeIntervals?: ReadonlyMap<string, number>;
  offline?: readonly OfflineInterval[];
  /** Targets that get a loss lane, hidden ones included so the height never changes. */
  laneTaskIds: readonly string[];
};

const LANE_HEIGHT = 5;
const LANE_GAP = 4;

const offlineSetters = new WeakMap<HTMLElement, (intervals: readonly OfflineInterval[]) => void>();

/** Redraws a rendered chart's offline bands in place, keeping any hover readout. */
export function setChartOffline(container: HTMLElement, intervals: readonly OfflineInterval[]): void {
  offlineSetters.get(container)?.(intervals);
}

export type ChartCursor = { locked: number | null; release?: () => void };
const sessions = new WeakMap<HTMLElement, AbortController>();

// Stable positions in the SVG tree. Only allocate a new child when the
// shape of a series changes (a gap, a spread band, a new probe).
function svgSlot<K extends keyof SVGElementTagNameMap>(parent: Element, index: number, tag: K): SVGElementTagNameMap[K] {
  const old = parent.children[index];
  if (old?.localName === tag) return old as SVGElementTagNameMap[K];
  const node = svgElement(tag);
  if (old) old.replaceWith(node);
  else parent.append(node);
  return node;
}

function trim(parent: Element, count: number) {
  while (parent.children.length > count) parent.lastElementChild!.remove();
}

function attr(node: Element, key: string, value: string) {
  if (node.getAttribute(key) !== value) node.setAttribute(key, value);
}

export function renderLatencyChart(container: HTMLElement, options: LatencyChartOptions): void {
  sessions.get(container)?.abort();
  offlineSetters.delete(container);
  const { cursor } = options;
  cursor.release = undefined;
  const previous = container.querySelector<SVGSVGElement>('.graph');
  const hover = previous?.dataset.hover;
  const events = new AbortController();
  sessions.set(container, events);
  const { signal } = events;
  const series = options.visibleTaskIds.map((taskId) =>
    options.query?.series.find((item) => item.taskId === taskId) ?? { taskId, label: taskId, points: [] });
  const points = series.flatMap((item) => item.points);
  if (points.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'chart-message muted';
    empty.textContent = options.resource ? 'no history records' : 'no latency records';
    container.replaceChildren(empty);
    return;
  }

  const earliest = points.reduce((value, point) => Math.min(value, point.timestamp), Number.POSITIVE_INFINITY);
  const latest = points.reduce((value, point) => Math.max(value, point.timestamp), Number.NEGATIVE_INFINITY);
  const start = options.query?.start || earliest;
  const end = options.query?.end || latest;
  const timeSpan = Math.max(1, end - start);
  // The ceiling leaves room for the top of each spread band.
  const peak = points.reduce((max, point) => Math.max(max, point.value ?? 0), 0);
  const byteStep = Math.max(1024, 2 ** Math.ceil(Math.log2(peak / 4)));
  const ceiling = options.resource === 'cpu' ? 100 : options.resource ? byteStep * 4
    : latencyCeiling(points.map((point) => ({
      ...point,
      value: point.value === null ? null : point.value + (point.spread ?? 0),
    })));
  const ticks = options.resource ? [0, ceiling / 4, ceiling / 2, ceiling * 3 / 4, ceiling] : latencyTicks(ceiling);
  const formatValue = options.resource === 'cpu' ? (value: number) => `${Number(value.toFixed(1))}%`
    : options.resource === 'mem' ? formatBytes
    : options.resource === 'network' ? formatSpeed
    : (value: number) => `${value.toFixed(1)}ms`;
  const chartName = options.resource === 'cpu' ? 'CPU history'
    : options.resource === 'mem' ? 'Memory history'
    : options.resource === 'network' ? 'Network history' : 'Latency chart';
  const toX = (timestamp: number): number => (timestamp - start) / timeSpan * 1000;
  const toY = (value: number): number => 280 - Math.min(ceiling, value) / ceiling * 280;
  function block(parent: HTMLElement, name: string) {
    const old = parent.querySelector<HTMLElement>(`:scope > .${name}`);
    if (old) return old;
    const el = document.createElement('div');
    el.className = name;
    parent.append(el);
    return el;
  }
  function tickLabel(parent: HTMLElement, index: number, value: string) {
    const span = parent.children[index] as HTMLElement | undefined ?? document.createElement('span');
    updateText(span, value);
    if (!span.parentElement) parent.append(span);
    return span;
  }
  if (!previous) container.replaceChildren();
  const stage = block(container, 'graph-wrap');
  stage.classList.toggle('byte-graph', options.resource === 'network' || options.resource === 'mem');
  const graphArea = block(stage, 'graph-area');
  const plot = block(graphArea, 'graph-plot');
  const axis = block(plot, 'axis-y');
  const graph = svgSlot(plot, 1, 'svg');
  if (!previous) {
    graph.classList.add('graph');
    graph.setAttribute('viewBox', '0 0 1000 280');
    graph.setAttribute('preserveAspectRatio', 'none');
    graph.setAttribute('role', 'img');
  }
  attr(graph, 'aria-label', chartName);
  updateText(svgSlot(graph, 0, 'desc'), options.resource ? 'Average values over time.' : 'Each target has a dedicated color.');
  const grid = svgSlot(graph, 1, 'g');
  grid.classList.add('graph-grid');
  ticks.forEach((value, i) => {
    const y = toY(value);
    tickLabel(axis, i, value === 0 ? '0' : options.resource ? formatValue(value) : `${value}ms`).style.top = `${y / 280 * 100}%`;
    const line = svgSlot(grid, i, 'line');
    attr(line, 'x1', '0');
    attr(line, 'x2', '1000');
    attr(line, 'y1', String(y));
    attr(line, 'y2', String(y));
  });
  trim(axis, ticks.length);
  trim(grid, ticks.length);
  const offlineBands = svgSlot(graph, 2, 'g');
  let offline: OfflineInterval[] = [];
  let initialized = false;
  const drawOffline = (intervals: readonly OfflineInterval[]): void => {
    const next = intervals.filter((interval) => interval.end > start && interval.start < end);
    if (initialized && next.length === offline.length && next.every((interval, index) =>
      interval.start === offline[index]!.start && interval.end === offline[index]!.end && interval.ongoing === offline[index]!.ongoing)) return;
    initialized = true;
    offline = next;
    trim(offlineBands, next.length);
    offline.forEach((interval, i) => {
      const band = svgSlot(offlineBands, i, 'rect');
      attr(band, 'class', interval.ongoing ? 'offline-band' : 'record-gap');
      const x = toX(Math.max(start, interval.start));
      attr(band, 'x', x.toFixed(3));
      attr(band, 'y', '0');
      attr(band, 'width', Math.max(1, toX(Math.min(end, interval.end)) - x).toFixed(3));
      attr(band, 'height', '280');
    });
  };
  drawOffline(options.offline ?? []);
  offlineSetters.set(container, drawOffline);

  const crosshair = svgSlot(graph, 3, 'line');
  crosshair.classList.add('cross');
  crosshair.setAttribute('x1', '0');
  crosshair.setAttribute('x2', '0');
  crosshair.setAttribute('y1', '0');
  crosshair.setAttribute('y2', '280');
  crosshair.style.visibility = 'hidden';

  // The SVG stretches non-uniformly, so dots are zero-length round-capped paths
  // with non-scaling strokes rather than circles, which would render as ellipses.
  const dotPath = (x: number, y: number): string => `M ${x.toFixed(3)} ${y.toFixed(3)} l 0 0`;
  const markers = new Map<string, SVGPathElement>();
  const colorOf = (taskId: string): string => options.colorAssignments.get(taskId) ?? 'currentColor';
  const intervals = new Map(series.map((item) => {
    const interval = item.intervalSeconds ?? options.probeIntervals?.get(item.taskId);
    if (interval && interval > 0) {
      return [item.taskId, interval * 1000] as const;
    }
    if (!options.resource) {
      return [item.taskId, 60_000] as const;
    }
    const times = item.points.map((point) => point.timestamp).sort((a, b) => a - b);
    const gaps = times.slice(1).map((time, index) => time - times[index]!).filter((gap) => gap > 0).sort((a, b) => a - b);
    // A single large gap provides no evidence about a node's collection cadence.
    const cadence = gaps.length >= 2 ? gaps[Math.floor((gaps.length - 1) / 4)]! : 5000;
    return [item.taskId, Math.min(cadence, 60_000)] as const;
  }));
  const sampleInterval = (item: LatencySeries): number => intervals.get(item.taskId)
    ?? (item.intervalSeconds ?? options.probeIntervals?.get(item.taskId) ?? 60) * 1000;
  series.forEach((lineSeries, index) => {
    const color = colorOf(lineSeries.taskId);
    const group = svgSlot(graph, 4 + index * 2, 'g');
    let part = 0;
    attr(group, 'aria-label', options.labels.get(lineSeries.taskId) ?? lineSeries.label);
    for (const run of buildLatencyRuns(lineSeries.points, sampleInterval(lineSeries))) {
      const first = run[0];
      if (!first) {
        continue;
      }
      // Smokeping-style band: mean ± one standard deviation of the replied probes.
      if (run.length > 1 && run.every((point) => typeof point.spread === 'number')) {
        const upper = run.map((point) => `${toX(point.timestamp).toFixed(3)},${toY(point.value + point.spread!).toFixed(3)}`);
        const lower = run.map((point) => `${toX(point.timestamp).toFixed(3)},${toY(Math.max(0, point.value - point.spread!)).toFixed(3)}`).reverse();
        const band = svgSlot(group, part++, 'polygon');
        band.classList.add('latency-band');
        band.style.fill = color;
        attr(band, 'points', [...upper, ...lower].join(' '));
      }
      const path = svgSlot(group, part++, 'path');
      path.style.stroke = color;
      if (run.length === 1) {
        attr(path, 'class', 'latency-dot');
        attr(path, 'd', dotPath(toX(first.timestamp), toY(first.value)));
      } else {
        attr(path, 'class', 'latency-segment');
        const commands = [`M ${toX(first.timestamp).toFixed(3)} ${toY(first.value).toFixed(3)}`];
        for (const point of run.slice(1)) {
          commands.push(`L ${toX(point.timestamp).toFixed(3)} ${toY(point.value).toFixed(3)}`);
        }
        attr(path, 'd', commands.join(' '));
      }
    }
    trim(group, part);
    const marker = svgSlot(graph, 5 + index * 2, 'path');
    marker.classList.add('point');
    marker.style.stroke = color;
    marker.style.visibility = 'hidden';

    markers.set(lineSeries.taskId, marker);
  });
  trim(graph, 4 + series.length * 2);

  // One loss lane per target, in legend order. Loss is drawn in the target's own
  // color, brighter with more loss; hidden targets keep a dimmed lane.
  const laneTaskIds = options.resource ? [] : options.laneTaskIds;
  if (laneTaskIds.length > 0) {
    const lanes = block(graphArea, 'loss-lanes');
    if (plot.nextElementSibling !== lanes) plot.after(lanes);
    lanes.setAttribute('aria-hidden', 'true');
    const laneHeight = laneTaskIds.length * (LANE_HEIGHT + LANE_GAP) - LANE_GAP;
    const laneSvg = svgSlot(lanes, 0, 'svg');
    trim(laneSvg, laneTaskIds.length);
    attr(laneSvg, 'viewBox', `0 0 1000 ${laneHeight}`);
    attr(laneSvg, 'preserveAspectRatio', 'none');
    laneSvg.style.height = `${laneHeight}px`;
    laneTaskIds.forEach((taskId, row) => {
      const y = row * (LANE_HEIGHT + LANE_GAP);
      const color = colorOf(taskId);
      const lane = svgSlot(laneSvg, row, 'g');
      lane.classList.toggle('is-hidden', !options.visibleTaskIds.includes(taskId));
      let cellIndex = 0;
      const track = svgSlot(lane, cellIndex++, 'rect');
      track.classList.add('loss-track');
      attr(track, 'x', '0');
      attr(track, 'y', String(y));
      attr(track, 'width', '1000');
      attr(track, 'height', String(LANE_HEIGHT));

      const item = options.query?.series.find((entry) => entry.taskId === taskId);
      if (!item) {
        trim(lane, cellIndex);
        return;
      }
      const bucketWidth = Math.max(0.5, sampleInterval(item) / timeSpan * 1000);
      for (const point of item.points) {
        const loss = point.value === -1 ? 1 : point.loss ?? 0;
        if (loss <= 0) {
          continue;
        }
        const cell = svgSlot(lane, cellIndex++, 'rect');
        attr(cell, 'x', (toX(point.timestamp) - (item.intervalSeconds ? 0 : bucketWidth / 2)).toFixed(3));
        attr(cell, 'y', String(y));
        attr(cell, 'width', bucketWidth.toFixed(3));
        attr(cell, 'height', String(LANE_HEIGHT));
        cell.style.fill = color;
        cell.style.fillOpacity = Math.min(1, 0.3 + loss * 1.6).toFixed(2);
      }
      trim(lane, cellIndex);
    });
  } else graphArea.querySelector('.loss-lanes')?.remove();

  const formatTime = createLatencyTimeFormatter(options.rangeHours);
  const xAxis = block(graphArea, 'axis-x');
  for (let index = 0; index < 4; index += 1) {
    tickLabel(xAxis, index, formatTime(start + timeSpan * index / 3));
  }
  const readout = block(graphArea, 'chart-readout');
  readout.replaceChildren();
  readout.hidden = true;
  const timestampLabel = document.createElement('span');
  timestampLabel.className = 'chart-readout-time';
  const offlineLabel = document.createElement('span');
  offlineLabel.className = 'chart-readout-item';
  offlineLabel.append(' · ');
  const down = document.createElement('span');
  down.className = 'danger';
  down.textContent = 'record gap';
  offlineLabel.append(down);
  readout.append(timestampLabel, ' ', offlineLabel);
  const readings = new Map(series.map((lineSeries) => {
    const value = document.createElement('span');
    value.className = 'chart-readout-item';
    const swatch = document.createElement('span');
    swatch.className = 'chart-readout-swatch';
    swatch.style.backgroundColor = colorOf(lineSeries.taskId);
    swatch.setAttribute('aria-hidden', 'true');
    const label = document.createTextNode('');
    value.append('· ', swatch, label);
    readout.append(' ', value);
    return [lineSeries.taskId, label] as const;
  }));
  let lastMinute: number | null = null;

  const clearInspection = (): void => {
    crosshair.style.visibility = 'hidden';
    markers.forEach((marker) => {
      marker.style.visibility = 'hidden';
    });
    readout.hidden = true;
    delete graph.dataset.inspectedTimestamp;
    delete graph.dataset.hover;
  };

  const inspectTimestamp = (timestamp: number): void => {
    graph.dataset.inspectedTimestamp = String(timestamp);
    const ratio = Math.max(0, Math.min(1, (timestamp - start) / timeSpan));
    const x = ratio * 1000;
    crosshair.setAttribute('x1', String(x));
    crosshair.setAttribute('x2', String(x));
    crosshair.style.visibility = 'visible';
    const entries = latencyReadoutEntries(timestamp, series, options.labels, sampleInterval);
    for (const entry of entries) {
      const marker = markers.get(entry.taskId);
      if (!marker) {
        continue;
      }
      if (entry.timestamp === null || entry.value === null) {
        if (marker.style.visibility !== 'hidden') marker.style.visibility = 'hidden';
        continue;
      }
      const path = dotPath(toX(entry.timestamp), toY(entry.value));
      if (marker.getAttribute('d') !== path) marker.setAttribute('d', path);
      if (marker.style.visibility !== 'visible') marker.style.visibility = 'visible';
    }
    const minute = Math.floor(timestamp / 60_000);
    if (minute !== lastMinute) {
      updateText(timestampLabel, formatTime(timestamp));
      lastMinute = minute;
    }
    const isOffline = offline.some((interval) => timestamp >= interval.start && timestamp <= interval.end);
    if (isOffline) updateText(down, offline.some(i => i.ongoing && timestamp >= i.start && timestamp <= i.end) ? 'offline' : 'record gap');
    if (offlineLabel.hidden === isOffline) offlineLabel.hidden = !isOffline;
    for (const entry of entries) {
      const label = readings.get(entry.taskId);
      if (!label) continue;
      const reading = entry.loss === 1
        ? '100% loss'
        : entry.value === null
          ? 'no sample'
          : formatValue(entry.value);
      const loss = entry.value !== null && entry.loss !== null && entry.loss > 0 ? ` ${formatLoss(entry.loss)}` : '';
      updateText(label, `${entry.label} ${reading}${loss}`);
    }
    readout.style.setProperty('--readout-position', `${ratio * 100}%`);
    if (readout.hidden) readout.hidden = false;
  };

  const inspectPointer = (clientX: number): void => {
    const bounds = graph.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width));
    graph.dataset.hover = String(clientX);
    inspectTimestamp(start + ratio * timeSpan);
  };

  let frame: number | null = null;
  let pendingX = 0;
  const cancelFrame = (): void => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };

  signal.addEventListener('abort', cancelFrame, { once: true });
  const release = () => {
    cursor.locked = null;
    delete graph.dataset.locked;
    clearInspection();
  };
  cursor.release = release;
  if (cursor.locked !== null) {
    if (cursor.locked >= start && cursor.locked <= end) {
      graph.dataset.locked = 'true';
      inspectTimestamp(cursor.locked);
    } else release();
  } else if (hover !== undefined) inspectPointer(Number(hover));
  else delete graph.dataset.locked;

  let press: PointerEvent | null = null;
  graph.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    cancelFrame();
    press = event;
    graph.setPointerCapture?.(event.pointerId);
    if (cursor.locked === null) inspectPointer(event.clientX);
  }, { signal });
  graph.addEventListener('pointermove', event => {
    if (cursor.locked !== null || !event.isPrimary) return;
    pendingX = event.clientX;
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (graph.isConnected) inspectPointer(pendingX);
    });
  }, { signal });
  graph.addEventListener('pointerup', event => {
    if (press === null || !event.isPrimary) return;
    cancelFrame();
    if (cursor.locked !== null) release();
    else {
      inspectPointer(event.clientX);
      if (Math.hypot(press.clientX - event.clientX, press.clientY - event.clientY) < 6 && graph.dataset.inspectedTimestamp) {
        cursor.locked = Number(graph.dataset.inspectedTimestamp);
        graph.dataset.locked = 'true';
        delete graph.dataset.hover;
      }
    }
    press = null;
  }, { signal });
  const leave = () => {
    press = null;
    cancelFrame();
    if (cursor.locked === null) clearInspection();
  };
  graph.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse') leave();
  }, { signal });
  graph.addEventListener('pointercancel', leave, { signal });
}
