import incidentsData from '../data/incidents.json';
import { usePolledResource } from './usePolledResource';
import { RequestError, requestJson } from '../utils/requestClient';

const statusApiUrl = import.meta.env.VITE_STATUS_API_URL || '';
const STATUS_POLL_MS = 60_000;

export type ComponentStatus = {
  id: string;
  name: string;
  status: 'operational' | 'degraded' | 'outage';
  uptime90Days: number[]; // 90 days array of percentages or status codes (1 = up, 0.5 = degraded, 0 = down)
  latencyMs: number;
};

export type Incident = {
  id: string;
  title: string;
  status: 'investigating' | 'identified' | 'monitoring' | 'resolved';
  impact: 'none' | 'minor' | 'major' | 'critical';
  date: string;
  resolvedAt?: string;
  updates: { timestamp: string; message: string }[];
};

export type StatusData = {
  overall: 'operational' | 'degraded' | 'outage';
  components: ComponentStatus[];
  incidents: Incident[];
  lastUpdated: string;
};

function malformed(message: string): RequestError {
  return new RequestError('malformed', message);
}

function parseComponent(value: unknown): ComponentStatus {
  if (typeof value !== 'object' || value === null) throw malformed('Status component is invalid');

  const component = value as Record<string, unknown>;
  const { id, name, status, uptime90Days, latencyMs } = component;

  if (typeof id !== 'string' || typeof name !== 'string') {
    throw malformed('Status component is missing an id or name');
  }
  if (status !== 'operational' && status !== 'degraded' && status !== 'outage') {
    throw malformed('Status component has an invalid status');
  }
  if (!Array.isArray(uptime90Days) || !uptime90Days.every((day) => typeof day === 'number')) {
    throw malformed('Status component has invalid uptime history');
  }
  if (typeof latencyMs !== 'number' || !Number.isFinite(latencyMs)) {
    throw malformed('Status component has an invalid latency');
  }

  return { id, name, status, uptime90Days, latencyMs };
}

/** Validates the status API payload and folds in the local incident log. */
export function parseStatusPayload(payload: unknown): StatusData {
  if (typeof payload !== 'object' || payload === null) {
    throw malformed('Status response is not an object');
  }

  const components = (payload as { components?: unknown }).components;
  if (!Array.isArray(components)) throw malformed('Status response has no components');

  const parsed = components.map(parseComponent);
  if (!parsed.some((component) => /stellar/i.test(component.name))) {
    throw malformed('Status response is missing Stellar');
  }

  return {
    overall: parsed.some((component) => component.status === 'outage')
      ? 'outage'
      : parsed.some((component) => component.status === 'degraded')
        ? 'degraded'
        : 'operational',
    components: parsed,
    incidents: incidentsData.incidents as Incident[],
    lastUpdated: new Date().toISOString(),
  };
}

function loadStatus(signal: AbortSignal): Promise<StatusData> {
  return requestJson({
    url: statusApiUrl,
    key: 'status',
    signal,
    allowStaleOnError: true,
    parse: parseStatusPayload,
  });
}

export function useStatus() {
  const configured = statusApiUrl.length > 0;
  const { data, error, loading, updatedAt, refresh } = usePolledResource<StatusData>(
    'status',
    loadStatus,
    STATUS_POLL_MS,
    configured,
  );

  return {
    data,
    loading: configured ? loading : false,
    error: configured ? (error?.message ?? null) : 'Status endpoint unavailable',
    refetch: refresh,
    lastUpdated: updatedAt ? new Date(updatedAt).toISOString() : null,
    configured,
  };
}
