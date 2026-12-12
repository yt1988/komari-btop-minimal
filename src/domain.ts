export type ResourceUsage = {
  total: number | null;
  used: number | null;
};

export type NetworkUsage = {
  up: number | null;
  down: number | null;
  totalUp: number | null;
  totalDown: number | null;
};

export type NodeMetadata = {
  uuid: string;
  name: string;
  group: string;
  region: string;
  weight: number;
  memTotal: number;
  diskTotal: number;
  trafficLimit: number;
  trafficLimitType: string;
  createdAt: number | null;
};

export type LiveReport = {
  cpuUsage: number | null;
  ram: ResourceUsage | null;
  disk: ResourceUsage | null;
  network: NetworkUsage | null;
  updatedAt: number | null;
};

export type LiveSnapshot = {
  online: string[];
  data: Record<string, LiveReport>;
};

export type NodeState = {
  health?: import('./health').Health;
  metadata: NodeMetadata;
  /** False until the first live snapshot arrives; the node is then neither online nor offline. */
  live: boolean;
  online: boolean;
  report: LiveReport | null;
  lastReportAt: number | null;
};

export type PingTask = {
  id: string;
  name: string;
  clients: string[];
  defaultOn: boolean;
  type: string;
  interval: number;
};

export type LatencyPoint = {
  timestamp: number;
  /** Mean latency of the probes that got a reply; null when every probe was lost. */
  value: number | null;
  /** Standard deviation of the replied probes in the bucket. */
  spread?: number | null;
  /** Lost share of the bucket's probes, 0..1. */
  loss?: number | null;
  /** Probes in the bucket, lost ones included. */
  samples?: number | null;
};

export type ResourceMetric = 'cpu' | 'mem' | 'network';
export type HistoryMetric = 'latency' | ResourceMetric;

export type LatencySeries = {
  taskId: string;
  label: string;
  /** Bucket width, when the API returned aggregated rather than raw samples. */
  intervalSeconds?: number;
  points: LatencyPoint[];
};

export type LatencyQuery = {
  missing?: string[];
  start: number;
  end: number;
  intervalSeconds: number;
  series: LatencySeries[];
};

