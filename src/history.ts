import type { LatencyPoint, LatencyQuery } from './domain';

export function refreshDelay(hours: number, query?: LatencyQuery): number {
  const cap = hours >= 720 ? 15 : hours >= 168 ? 10 : hours >= 72 ? 5 : hours >= 24 ? 2 : 1;
  const intervals = query?.series.map(s => s.intervalSeconds ?? query.intervalSeconds) ?? [];
  if (query?.missing?.length || (query && !intervals.length)) return 60_000;
  return Math.max(60, Math.min(cap * 60, ...intervals)) * 1000;
}

export function rangeStats(points: readonly LatencyPoint[]) {
  let sum = 0, count = 0, max = -Infinity;
  for (const { value, samples } of points) {
    if (value === null || !Number.isFinite(value) || value < 0 || samples === 0) continue;
    const weight = samples && samples > 0 ? samples : 1;
    sum += value * weight;
    count += weight;
    max = Math.max(max, value);
  }
  return count ? { avg: sum / count, max } : null;
}

export function sameHistory(a: LatencyQuery | null, b: LatencyQuery): boolean {
  return !!a && a.start === b.start && a.end === b.end && a.intervalSeconds === b.intervalSeconds
    && a.missing?.join() === b.missing?.join() && a.series.length === b.series.length
    && a.series.every((s, i) => {
      const t = b.series[i]!;
      return t.taskId === s.taskId && s.label === t.label && t.intervalSeconds === s.intervalSeconds
        && s.points.length === t.points.length && s.points.every((p, j) => {
          const q = t.points[j]!;
          return p.timestamp === q.timestamp && p.value === q.value && p.spread === q.spread
            && p.loss === q.loss && p.samples === q.samples;
        });
    });
}
