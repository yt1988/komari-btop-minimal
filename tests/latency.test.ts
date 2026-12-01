import { describe, expect, it } from 'vitest';
import {
  LATENCY_RANGES,
  LATENCY_SERIES_COLORS,
  buildLatencyRuns,
  buildLatencySegments,
  latencyReadoutEntries,
  latencyCeiling,
  latencyTicks,
  parseLatencyRange,
  resolveLatencyTargets,
  toggleVisibleTasks,
} from '../src/latency';
import {
  parseLatencyColorRegistry,
  reconcileLatencyColors,
  serializeLatencyColorRegistry,
} from '../src/latencyColors';

describe('latency selection and segmentation', () => {
  it('exposes the six exact ranges with 24h as the default', () => {
    expect(LATENCY_RANGES).toEqual([
      { label: '1h', hours: 1 },
      { label: '6h', hours: 6 },
      { label: '24h', hours: 24 },
      { label: '3d', hours: 72 },
      { label: '7d', hours: 168 },
      { label: '30d', hours: 720 },
    ]);
  });

  it('never allows an empty task selection', () => {
    expect(toggleVisibleTasks(['unicom', 'mobile'], ['unicom', 'mobile'], 'unicom')).toEqual(['unicom']);
    expect(toggleVisibleTasks(['unicom', 'mobile'], ['unicom'], 'unicom')).toEqual(['unicom', 'mobile']);
    expect(toggleVisibleTasks(['unicom', 'mobile', 'telecom'], ['unicom', 'mobile'], 'unicom')).toEqual(['mobile']);
    expect(toggleVisibleTasks(['unicom', 'mobile'], ['unicom'], 'mobile')).toEqual(['unicom', 'mobile']);
  });

  it('keeps a series continuous when it crosses latency thresholds', () => {
    const segments = buildLatencySegments([
      { timestamp: 0, value: 50 },
      { timestamp: 10, value: 250 },
    ], 100);
    expect(segments.map((segment) => [segment.from.timestamp, segment.to.timestamp])).toEqual([[0, 10]]);
    expect(latencyCeiling([{ timestamp: 0, value: 201 }])).toBe(300);
  });

  it('keeps existing colors when a fourth probe joins the chart', () => {
    const registry = new Map();
    const initial = reconcileLatencyColors(registry, 'node-a', ['1', '4', '7']);
    expect([...initial.values()]).toEqual(['#3987e5', '#7046c7', '#a35229']);
    const extended = reconcileLatencyColors(registry, 'node-a', ['7', '3', '1', '4']);
    expect(new Set(extended.values()).size).toBe(4);
    for (const [taskId, color] of initial) expect(extended.get(taskId)).toBe(color);
  });

  it('assigns colors past the fixed palette and persists those for identified probes', () => {
    const registry = new Map();
    const taskIds = Array.from({ length: LATENCY_SERIES_COLORS.length + 4 }, (_, index) => String(index));
    const colors = reconcileLatencyColors(registry, 'node-a', [...taskIds, 'series-0']);
    expect(new Set(colors.values()).size).toBe(taskIds.length + 1);
    const restored = parseLatencyColorRegistry(serializeLatencyColorRegistry(registry));
    expect(restored.get('node-a')?.has('series-0')).toBe(false);
    expect(reconcileLatencyColors(restored, 'node-a', [...taskIds.reverse(), 'series-0'])).toEqual(colors);
  });

  it('recovers safely from a corrupted persisted color registry', () => {
    expect(parseLatencyColorRegistry('not a registry')).toEqual(new Map());
    const registry = new Map([['node-a', new Map([['1', '#3987e5']])]]);
    expect(parseLatencyColorRegistry(serializeLatencyColorRegistry(registry))).toEqual(registry);
  });

  it('starts a new path when a sample gap is too large', () => {
    const segments = buildLatencySegments([
      { timestamp: 0, value: 20 },
      { timestamp: 100, value: 30 },
      { timestamp: 301, value: 40 },
    ], 100);
    expect(segments).toHaveLength(1);
    expect(segments[0]?.from.timestamp).toBe(0);
    expect(segments[0]?.to.timestamp).toBe(100);
  });

  it('builds continuous draw runs regardless of time-range sample density', () => {
    const dense = buildLatencyRuns([
      { timestamp: 0, value: 80 },
      { timestamp: 60_000, value: 81 },
      { timestamp: 120_000, value: 79 },
    ], 60_000);
    const sparse = buildLatencyRuns([
      { timestamp: 0, value: 80 },
      { timestamp: 3_600_000, value: 81 },
      { timestamp: 7_200_000, value: 79 },
    ], 3_600_000);
    expect(dense).toHaveLength(1);
    expect(dense[0]).toHaveLength(3);
    expect(sparse).toHaveLength(1);
    expect(sparse[0]).toHaveLength(3);
  });

  it('preserves gaps and unavailable samples as separate draw runs', () => {
    const runs = buildLatencyRuns([
      { timestamp: 0, value: 80 },
      { timestamp: 100, value: 81 },
      { timestamp: 200, value: null },
      { timestamp: 300, value: 82 },
      { timestamp: 400, value: 83 },
      { timestamp: 800, value: 84 },
      { timestamp: 900, value: 85 },
    ], 100);
    expect(runs.map((run) => run.map((point) => point.timestamp))).toEqual([
      [0, 100],
      [300, 400],
      [800, 900],
    ]);
  });

  it('keeps missing buckets and total loss distinct from a neighbouring latency value', () => {
    const labels = new Map([['1', 'unicom']]);
    const series = [{
      taskId: '1',
      label: '1',
      intervalSeconds: 60,
      points: [
        { timestamp: 0, value: 42 },
        { timestamp: 120_000, value: null, loss: 1 },
        { timestamp: 180_000, value: -1 },
        { timestamp: 240_000, value: 20 },
      ],
    }];
    const at = (timestamp: number) => latencyReadoutEntries(timestamp, series, labels, () => 60_000)[0];
    expect(at(59_999)).toMatchObject({ label: 'unicom', value: 42 });
    expect(at(60_000)).toMatchObject({ timestamp: null, value: null, loss: null });
    expect(at(140_000)).toMatchObject({ timestamp: 120_000, value: null, loss: 1 });
    expect(at(200_000)).toMatchObject({ value: null, loss: 1 });
    expect(at(240_000)).toMatchObject({ value: 20 });
  });

  it('only reads a nearby raw sample within half the configured probe interval', () => {
    const series = [{ taskId: '1', label: '1', points: [{ timestamp: 100_000, value: 12 }] }];
    expect(latencyReadoutEntries(110_000, series, new Map(), () => 20_000)[0]?.value).toBe(12);
    expect(latencyReadoutEntries(110_001, series, new Map(), () => 20_000)[0]?.value).toBeNull();
  });
});


describe('latency targets', () => {
  const series = (taskId: string) => ({ taskId, label: taskId, points: [{ timestamp: 1, value: 10 }] });
  const task = (id: string, name: string, clients: string[]) => ({ id, name, clients, defaultOn: false, type: 'icmp', interval: 60 });

  it('hides history from tasks no longer assigned to the node', () => {
    const tasks = [task('1', 'BJ.CU', []), task('2', 'BJ.CU.6', ['node'])];
    expect([...resolveLatencyTargets(tasks, true, 'node', [series('1'), series('2')])]).toEqual([['2', 'BJ.CU.6']]);
  });

  it('falls back to returned series while the task list is unavailable', () => {
    expect([...resolveLatencyTargets([], false, 'node', [series('1'), series('2')])]).toEqual([['1', '1'], ['2', '2']]);
  });
});

describe('latency chart visibility', () => {
  it('keeps an isolated sample as its own drawable run', () => {
    const fiveMinutes = 300_000;
    const runs = buildLatencyRuns([
      { timestamp: 0, value: 181 },
      { timestamp: 6 * fiveMinutes, value: 248 },
      { timestamp: 7 * fiveMinutes, value: 305 },
    ], fiveMinutes);
    expect(runs.map((run) => run.map((point) => point.value))).toEqual([[181], [248, 305]]);
  });

  it('labels the axis with evenly spaced ticks that end at the ceiling', () => {
    expect(latencyTicks(latencyCeiling([{ timestamp: 0, value: 120 }]))).toEqual([0, 100, 200, 300]);
    expect(latencyTicks(latencyCeiling([{ timestamp: 0, value: 311 }]))).toEqual([0, 100, 200, 300, 400]);
    expect(latencyCeiling([{ timestamp: 0, value: 650 }])).toBe(800);
    expect(latencyTicks(800)).toEqual([0, 200, 400, 600, 800]);
  });
});

describe('stored latency range', () => {
  it('accepts only the offered ranges', () => {
    expect(['1', '168', 720].map(parseLatencyRange)).toEqual([1, 168, 720]);
    expect([null, '', '5', 'abc', '24.5'].map(parseLatencyRange)).toEqual([null, null, null, null, null]);
  });
});
