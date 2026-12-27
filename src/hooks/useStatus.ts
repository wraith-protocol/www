import { useState, useEffect, useCallback } from 'react';
import incidentsData from '../data/incidents.json';
import { apiClient, subscribeToStatus } from '../lib/apiClient';

export type { ComponentStatus } from '../lib/apiClient';
import type { ComponentStatus } from '../lib/apiClient';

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

export function useStatus() {
  const [data, setData] = useState<StatusData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);

  const fetchStatus = useCallback(async () => {
    try {
      const { components: apiComponents } = await apiClient.getStatus({ force: true });
      setData({
        overall: apiComponents.some((c) => c.status === 'outage')
          ? 'outage'
          : apiComponents.some((c) => c.status === 'degraded')
            ? 'degraded'
            : 'operational',
        components: apiComponents,
        incidents: incidentsData.incidents as Incident[],
        lastUpdated: new Date().toISOString(),
      });
      setError(null);
      setLastUpdated(new Date().toISOString());
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : 'Failed to fetch status data');
      setLastUpdated(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(
    () =>
      subscribeToStatus(({ data: status, error: pollError }) => {
        if (status) {
          const apiComponents = status.components;
          setData({
            overall: apiComponents.some((c) => c.status === 'outage')
              ? 'outage'
              : apiComponents.some((c) => c.status === 'degraded')
                ? 'degraded'
                : 'operational',
            components: apiComponents,
            incidents: incidentsData.incidents as Incident[],
            lastUpdated: new Date().toISOString(),
          });
          setError(null);
          setLastUpdated(new Date().toISOString());
        } else {
          setData(null);
          setError(pollError instanceof Error ? pollError.message : 'Failed to fetch status data');
          setLastUpdated(null);
        }
        setLoading(false);
      }),
    [],
  );

  return { data, loading, error, refetch: fetchStatus, lastUpdated };
}
