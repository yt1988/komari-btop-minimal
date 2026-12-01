import { LATENCY_SERIES_COLORS } from './latency';

export type LatencyColorAssignment = ReadonlyMap<string, string>;
export type NodeLatencyColorRegistry = Map<string, Map<string, string>>;

const generatedColor = /^hsl\(\d{1,3}\.\d{3} 64% 64%\)$/;

function paletteColor(index: number): string {
  // Advance by the golden angle to spread supplemental colors around the hue wheel.
  const hue = (index - LATENCY_SERIES_COLORS.length) * 137.508 % 360;
  return LATENCY_SERIES_COLORS[index] ?? `hsl(${hue.toFixed(3)} 64% 64%)`;
}

function isStableTaskId(taskId: string): boolean {
  return !taskId.startsWith('series-');
}

export function reconcileLatencyColors(registry: NodeLatencyColorRegistry, uuid: string, taskIds: readonly string[]): LatencyColorAssignment {
  const knownIds = [...new Set(taskIds)].sort();
  const stableIds = knownIds.filter(isStableTaskId);
  const known = new Set(stableIds);
  const existing = registry.get(uuid) ?? new Map<string, string>();
  const assignments = new Map([...existing].filter(([taskId]) => known.has(taskId)));
  const usedColors = new Set(assignments.values());
  let slot = 0;
  const nextColor = (): string => {
    let color = paletteColor(slot++);
    while (usedColors.has(color)) color = paletteColor(slot++);
    usedColors.add(color);
    return color;
  };
  for (const taskId of stableIds) {
    if (!assignments.has(taskId)) assignments.set(taskId, nextColor());
  }
  registry.set(uuid, assignments);
  const chartColors = new Map(assignments);
  for (const taskId of knownIds) {
    if (!chartColors.has(taskId)) chartColors.set(taskId, nextColor());
  }
  return chartColors;
}

export function serializeLatencyColorRegistry(registry: NodeLatencyColorRegistry): unknown {
  return [...registry.entries()].map(([uuid, assignments]) => [uuid, [...assignments.entries()]]);
}

export function parseLatencyColorRegistry(value: unknown, maxScopes = 32): NodeLatencyColorRegistry {
  if (!Array.isArray(value) || value.length > maxScopes) return new Map();
  const registry: NodeLatencyColorRegistry = new Map();
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !Array.isArray(entry[1])) return new Map();
    const [uuid, rawAssignments] = entry as [string, unknown[]];
    if (!uuid) return new Map();
    const assignments = new Map<string, string>();
    const usedColors = new Set<string>();
    for (const item of rawAssignments) {
      if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== 'string' || typeof item[1] !== 'string') return new Map();
      const [taskId, color] = item;
      const knownColor = LATENCY_SERIES_COLORS.some((entry) => entry === color) || generatedColor.test(color);
      if (!taskId || !knownColor || assignments.has(taskId) || usedColors.has(color)) return new Map();
      assignments.set(taskId, color);
      usedColors.add(color);
    }
    registry.set(uuid, assignments);
  }
  return registry;
}
