import type { LiveReport, NodeMetadata, ResourceUsage } from './domain';
import { calculateTrafficUsage } from './traffic';

export type Issue = 'offline' | 'warnings';
export type Health = { stale: boolean; cpu: boolean; mem: boolean; disk: boolean; quota: boolean };
export function issue(health?: Health): boolean {
  return !!health && (health.stale || health.cpu || health.mem || health.disk || health.quota);
}

function high(usage?: ResourceUsage | null): boolean {
  return !!usage?.total && usage.used != null && usage.used / usage.total >= 0.9;
}

type Observation = {
  stamp: number | null;
  advanced: number;
  seen: number;
  interval: number;
  cpuSince: number;
  memSince: number;
  health: Health;
};

// Only count time observed in consecutive successful snapshots. Never compare
// the agent's wall clock with the browser's clock, or age out unpolled nodes.
export function healthMonitor() {
  const observations = new Map<string, Observation>();
  function observe(node: NodeMetadata, report: LiveReport | undefined, online: boolean, now: number) {
    const old = observations.get(node.uuid);
    if (!online) return observations.delete(node.uuid);
    const stamp = report?.updatedAt ?? null;
    const continuous = old && now >= old.seen && now - old.seen < 9000;
    const prev = continuous ? old : undefined;
    const fresh = !!report && (stamp === null || stamp !== prev?.stamp);
    const advanced = fresh ? now : prev?.advanced ?? now;
    const elapsed = prev ? now - prev.advanced : 0;
    const interval = fresh && prev && elapsed > 0 && (!prev.health.stale || elapsed <= 60_000)
      ? Math.max(elapsed, prev.interval * 0.8) : prev?.interval ?? 10_000;
    const stale = now - advanced >= Math.max(30_000, interval * 3);
    const cpuSince = !stale && (report?.cpuUsage ?? 0) >= 90 ? Math.min(prev?.cpuSince ?? now, now) : Infinity;
    const memSince = !stale && high(report?.ram) ? Math.min(prev?.memSince ?? now, now) : Infinity;
    const net = report?.network;
    const used = calculateTrafficUsage({ up: net?.totalUp ?? null, down: net?.totalDown ?? null }, node.trafficLimitType);
    const health = {
      stale, cpu: now - cpuSince >= 60_000,
      mem: now - memSince >= 60_000, disk: high(report?.disk),
      quota: node.trafficLimit > 0 && used !== null && used / node.trafficLimit > 0.8,
    };
    observations.set(node.uuid, { stamp, advanced, seen: now, interval, cpuSince, memSince, health });
    const before = old?.health;
    return before ? before.stale !== stale || before.cpu !== health.cpu || before.mem !== health.mem
      || before.disk !== health.disk || before.quota !== health.quota : issue(health);
  }
  return { observe, get: (id: string) => observations.get(id)?.health,
    remove: (id: string) => observations.delete(id), clear: () => observations.clear() };
}
