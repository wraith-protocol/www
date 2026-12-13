import { useEffect, useState } from 'react';
import { useInView } from '../hooks/useInView';
import { trackOutbound } from '../utils/track';
import trustData from '../data/trust.json';

type AuditStatus = 'verified' | 'scheduled';

type AuditItem = {
  label: string;
  status: AuditStatus;
  detail: string;
  link: string;
};

const statusStyles: Record<AuditStatus, string> = {
  verified: 'border-tertiary text-tertiary',
  scheduled: 'border-outline-variant text-outline',
};

const statusText: Record<AuditStatus, string> = {
  verified: 'Verified',
  scheduled: 'Scheduled',
};

const HOUR_MS = 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

const updatedAtFormatter = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeZone: 'UTC',
});

function initials(label: string): string {
  return label
    .split(' ')
    .map((word) => word[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

function formatPercent(value: number): string {
  return value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function parsePercent(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d{1,3}(?:\.\d+)?$/.test(value.trim())) {
    return Number(value);
  }
  return null;
}

export type UptimeReading = {
  percent: string;
  windowLabel: string;
  updatedLabel: string;
};

/**
 * Turns an uptime API payload into a displayable reading.
 *
 * Returns null when the payload is missing the measurement window, has an
 * unusable percentage, or its update time is invalid, in the future, or older
 * than `staleAfterHours`. Callers must treat null as "unavailable" and never
 * substitute a static percentage.
 */
export function parseUptimePayload(
  payload: unknown,
  staleAfterHours: number,
  now = Date.now(),
): UptimeReading | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;

  const percent = parsePercent(record['uptimePercent']);
  if (percent === null || percent < 0 || percent > 100) return null;

  const windowDays = record['windowDays'];
  if (typeof windowDays !== 'number' || !Number.isInteger(windowDays) || windowDays <= 0) {
    return null;
  }

  const updatedAtRaw = record['updatedAt'];
  if (typeof updatedAtRaw !== 'string') return null;
  const updatedAt = new Date(updatedAtRaw);
  if (Number.isNaN(updatedAt.getTime())) return null;

  const ageMs = now - updatedAt.getTime();
  if (ageMs > staleAfterHours * HOUR_MS) return null;
  if (ageMs < -MAX_FUTURE_SKEW_MS) return null;

  return {
    percent: formatPercent(percent),
    windowLabel: `Last ${windowDays} days`,
    updatedLabel: `Updated ${updatedAtFormatter.format(updatedAt)}`,
  };
}

type UptimeState =
  | { status: 'checking' }
  | { status: 'ready'; reading: UptimeReading }
  | { status: 'unavailable' };

export default function TrustStrip() {
  const { ref, isInView } = useInView({ threshold: 0.1 });
  const { integrations, uptime } = trustData;
  const audits = trustData.audits as { eyebrow: string; items: AuditItem[] };

  const [uptimeState, setUptimeState] = useState<UptimeState>({ status: 'checking' });

  useEffect(() => {
    const uptimeApiUrl = import.meta.env.VITE_UPTIME_API_URL || '';
    if (!uptimeApiUrl) {
      setUptimeState({ status: 'unavailable' });
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    async function loadUptime() {
      try {
        const res = await fetch(uptimeApiUrl, {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error('Uptime endpoint unavailable');
        const payload: unknown = await res.json();
        const reading = parseUptimePayload(payload, uptime.staleAfterHours);
        if (cancelled) return;
        setUptimeState(reading ? { status: 'ready', reading } : { status: 'unavailable' });
      } catch {
        if (!cancelled) setUptimeState({ status: 'unavailable' });
      }
    }

    void loadUptime();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [uptime.staleAfterHours]);

  const uptimeReady = uptimeState.status === 'ready' ? uptimeState.reading : null;
  const uptimeValue =
    uptimeReady?.percent !== undefined
      ? `${uptimeReady.percent}%`
      : uptimeState.status === 'checking'
        ? '--'
        : 'Unavailable';
  const uptimeDetail = uptimeReady
    ? `${uptimeReady.windowLabel} · ${uptimeReady.updatedLabel}`
    : uptimeState.status === 'checking'
      ? 'Checking uptime'
      : 'No verified uptime source';
  const uptimeAriaLabel = uptimeReady
    ? `Open the Wraith Protocol status page. ${uptimeReady.percent}% uptime over the ${uptimeReady.windowLabel.toLowerCase()}, ${uptimeReady.updatedLabel.toLowerCase()}.`
    : 'Open the Wraith Protocol status page. Live uptime is unavailable.';

  return (
    <section
      ref={ref}
      aria-label="Trust and reliability signals"
      className="border-t border-outline-variant-30 px-6 py-12 md:px-12"
    >
      <div className="mx-auto grid max-w-[1344px] gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {audits.items.map((item, index) => (
          <a
            key={item.label}
            href={item.link}
            target="_blank"
            onClick={trackOutbound('other')}
            rel="noopener noreferrer"
            className="group flex items-center gap-4 border border-outline-variant-30 bg-surface-container p-5 transition-colors duration-150 hover:border-outline"
            data-reveal={isInView}
            style={{ transitionDelay: isInView ? `${index * 60}ms` : '0ms' }}
          >
            <span
              className={`flex h-10 w-10 shrink-0 items-center justify-center border font-mono text-[11px] font-semibold ${statusStyles[item.status]}`}
              aria-hidden="true"
            >
              {initials(item.label)}
            </span>
            <div className="flex flex-col gap-0.5">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-[1.5px] text-outline">
                {statusText[item.status]}
              </span>
              <span className="font-heading text-[13px] font-semibold text-on-surface">
                {item.label}
              </span>
              <span className="font-body text-[11px] leading-[1.4] text-on-surface-variant">
                {item.detail}
              </span>
            </div>
          </a>
        ))}

        <a
          href={integrations.link}
          target="_blank"
          onClick={trackOutbound('other')}
          rel="noopener noreferrer"
          className="group flex flex-col justify-center gap-1 border border-outline-variant-30 bg-surface-container p-5 transition-colors duration-150 hover:border-outline"
          data-reveal={isInView}
          style={{ transitionDelay: isInView ? '120ms' : '0ms' }}
        >
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[1.5px] text-outline">
            {integrations.eyebrow}
          </span>
          <span className="font-heading text-[24px] font-bold tracking-[-1px] text-on-surface">
            {integrations.count}+
          </span>
          <span className="font-body text-[11px] leading-[1.4] text-on-surface-variant">
            {integrations.label}
          </span>
        </a>

        <a
          href={uptime.statusPageUrl}
          target="_blank"
          onClick={trackOutbound('other')}
          rel="noopener noreferrer"
          aria-label={uptimeAriaLabel}
          className="group flex flex-col justify-center gap-1 border border-outline-variant-30 bg-surface-container p-5 transition-colors duration-150 hover:border-outline"
          data-reveal={isInView}
          style={{ transitionDelay: isInView ? '180ms' : '0ms' }}
        >
          <span className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[1.5px] text-outline">
            <span
              className={`h-1.5 w-1.5 rounded-full ${uptimeReady ? 'bg-tertiary' : 'bg-outline'}`}
              aria-hidden="true"
            />
            {uptime.eyebrow}
          </span>
          <span className="font-heading text-[24px] font-bold tracking-[-1px] text-on-surface">
            {uptimeValue}
          </span>
          <span className="font-body text-[11px] leading-[1.4] text-on-surface-variant">
            {uptimeDetail}
          </span>
        </a>
      </div>
    </section>
  );
}
