import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LatencyQuery, LiveReport, NodeMetadata } from '../src/domain';
import { healthMonitor, issue } from '../src/health';
import { refreshDelay, rangeStats, sameHistory } from '../src/history';
import { cachedScaled, formatSpeed, formatTraffic } from '../src/format';
import { fetchLatency, isAccessDenied } from '../src/api/komari';
import { reconcileLiveSnapshot } from '../src/live';

const node: NodeMetadata = {
  uuid: 'node', name: 'Node', group: '', region: 'JP', weight: 0, createdAt: null,
  memTotal: 100, diskTotal: 100, trafficLimit: 100, trafficLimitType: 'up',
};
const report = (updatedAt: number): LiveReport => ({
  cpuUsage: 95, ram: { total: 100, used: 95 }, disk: null,
  network: { down: 900000000, up: 0, totalDown: null, totalUp: 1 }, updatedAt,
});

describe('observed node health', () => {
  it('requires a continuous minute, and ignores throughput and clock offset', () => {
    const h = healthMonitor();
    for (let t = 0; t < 60_000; t += 3000) {
      h.observe(node, report(t + 999_000), true, t);
      expect(issue(h.get('node'))).toBe(false);
    }
    h.observe(node, report(1_059_000), true, 60_000);
    expect(h.get('node')).toMatchObject({ cpu: true, mem: true });
    h.observe(node, report(1_159_000), true, 160_000);
    expect(issue(h.get('node'))).toBe(false);
  });

  it('keeps the last values while a single agent stalls and clears on recovery', () => {
    const h = healthMonitor();
    for (let t = 0; t <= 30_000; t += 3000) h.observe(node, report(1), true, t);
    expect(h.get('node')?.stale).toBe(true);
    expect(reconcileLiveSnapshot(new Set(['node']), new Map([['node', report(1)]]),
      { online: ['node'], data: {} }, 1)?.reports.get('node')).toEqual(report(1));
    h.observe(node, report(2), true, 33_000);
    expect(h.get('node')?.stale).toBe(false);
    h.observe(node, undefined, false, 36_000);
    expect(h.get('node')).toBeUndefined();
  });

  it('accounts for a slow reporting cadence, quota direction and disk', () => {
    const h = healthMonitor();
    for (let t = 0; t <= 72_000; t += 3000) {
      h.observe(node, report(Math.min(2, Math.floor(t / 18_000))), true, t);
    }
    expect(h.get('node')?.stale).toBe(false);
    const sample = report(9);
    sample.network!.totalUp = 96;
    sample.disk = { total: 100, used: 92 };
    h.observe(node, sample, true, 75_000);
    expect(h.get('node')).toMatchObject({ quota: true, disk: true });
    h.clear();
    expect(h.get('node')).toBeUndefined();
  });
});

it('limits refreshes by the shortest bucket, selected window and partial results', () => {
  const q: LatencyQuery = { start: 1, end: 100, intervalSeconds: 3600,
    series: [{ taskId: '1', label: '1', points: [] }] };
  expect([1,6,24,72,168,720].map(h => refreshDelay(h,q)/60000)).toEqual([1,1,2,5,10,15]);
  expect(refreshDelay(720,{ ...q, intervalSeconds: 90 })).toBe(90000);
  expect(refreshDelay(720,{ ...q, missing: ['loss'] })).toBe(60000);
  expect(sameHistory(q, structuredClone(q))).toBe(true);
  expect(sameHistory(q, { ...q, end: 101 })).toBe(false);
});

it('weights averages by samples and does not invent zeroes for gaps', () => {
  expect(rangeStats([{ timestamp: 1, value: 0, samples: 3 }, { timestamp: 2, value: 100 },
    { timestamp: 3, value: null }])).toEqual({ avg: 25, max: 100 });
  expect(rangeStats([])).toBeNull();
});

it('does not reformat subprecision changes or lose unit and zero transitions', () => {
  for (const [format, units] of [[formatSpeed, 5], [formatTraffic, 4]] as const) {
    const spy = vi.fn(format);
    const cached = cachedScaled(spy, units);
    for (const value of [1024, 1025, 1026]) expect(cached(value)).toBe(format(value));
    expect(spy).toHaveBeenCalledTimes(1);
    for (const value of [null,0,1,1023,1024**2-1,1024**2,1024**4,1024**5]) expect(cached(value)).toBe(format(value));
  }
});

describe('latency requests', () => {
  afterEach(() => vi.unstubAllGlobals());
  const series = (metric_key: string, value: number) => ({
    metric_key, tags: { task_id: 1 }, points: [{ time: 100, value, count: 5 }],
  });
  const rpc = (...rows: unknown[]) => Response.json({result:{series:rows}});
  it('combines means and loss even when the server reverses series order', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(rpc(series('ping.loss',0),series('ping.latency_ms',10)))
      .mockResolvedValueOnce(rpc(series('ping.latency_ms',2)));
    vi.stubGlobal('fetch',fetch);
    const data = await fetchLatency('node',24);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(data.series[0]?.points[0]).toMatchObject({value:10,spread:2,loss:0});
  });
  it('falls back to individual metrics and distinguishes missing loss from zero', async () => {
    vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json({error:{message:'unsupported'}}))
      .mockResolvedValueOnce(rpc()).mockResolvedValueOnce(rpc(series('ping.latency_ms',10))).mockResolvedValueOnce(rpc()));
    const data = await fetchLatency('node',24);
    expect(data.missing).toEqual(['jitter','loss']);
    expect(data.series[0]?.points[0]?.loss).toBeNull();
  });
  it('never treats denied access as missing quality data', async () => {
    vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(rpc()).mockResolvedValueOnce(new Response(null,{status:403})));
    expect(await fetchLatency('node',24).then(()=>false,isAccessDenied)).toBe(true);
  });
});
