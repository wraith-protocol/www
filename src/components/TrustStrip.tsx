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

type UptimeState =
  | { status: 'unavailable' }
  | { status: 'verified'; percent: string; windowLabel: string; updatedAt: string };

const statusStyles: Record<AuditStatus, string> = {
  verified: 'border-tertiary text-tertiary',
  scheduled: 'border-outline-variant text-outline',
};

const statusText: Record<AuditStatus, string> = {
  verified: 'Verified',
  scheduled: 'Scheduled',
};

const uptimeApiUrl = import.meta.env.VITE_UPTIME_API_URL || '';

/** Maximum age of an uptime payload before it is considered stale (24 hours). */
const STALE_MS = 24 * 60 * 60 * 1000;

function initials(label: string): string {
  return label
    .split(' ')
    .map((word) => word[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

function parseUptimePayload(payload: unknown): UptimeState {
  if (!payload || typeof payload !== 'object') return { status: 'unavailable' };

  const p = payload as Record<string, unknown>;

  const percent = typeof p.uptimePercent === 'string' || typeof p.uptimePercent === 'number'
    ? String(p.uptimePercent)
    : null;
  const windowLabel = typeof p.windowLabel === 'string' ? p.windowLabel : null;
  const updatedAt = typeof p.updatedAt === 'string' ? p.updatedAt : null;

  if (!percent || !windowLabel || !updatedAt) return { status: 'unavailable' };

  // Reject stale payloads.
  const updatedTime = Date.parse(updatedAt);
  if (Number.isNaN(updatedTime) || Date.now() - updatedTime > STALE_MS) {
    return { status: 'unavailable' };
  }

  return { status: 'verified', percent, windowLabel, updatedAt };
}

export default function TrustStrip() {
  const { ref, isInView } = useInView({ threshold: 0.1 });
  const { integrations, uptime } = trustData;
  const audits = trustData.audits as { eyebrow: string; items: AuditItem[] };

  const [uptimeState, setUptimeState] = useState<UptimeState>({ status: 'unavailable' });

  useEffect(() => {
    if (!uptimeApiUrl) return;
    let cancelled = false;

    async function loadUptime() {
      try {
        const res = await fetch(uptimeApiUrl, { headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error('Uptime endpoint unavailable');
        const payload: unknown = await res.json();
        const state = parseUptimePayload(payload);
        if (!cancelled) {
          setUptimeState(state);
        }
      } catch {
        // Fetch failed — leave the unavailable state in place.
      }
    }

    void loadUptime();

    return () => {
      cancelled = true;
    };
  }, []);

  const uptimeVerified = uptimeState.status === 'verified';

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
          aria-label={
            uptimeVerified
              ? `Open the Wraith Protocol status page — ${(uptimeState as Extract<UptimeState, { status: 'verified' }>).percent}% uptime, ${(uptimeState as Extract<UptimeState, { status: 'verified' }>).windowLabel.toLowerCase()}`
              : 'Open the Wraith Protocol status page — uptime data unavailable'
          }
          className="group flex flex-col justify-center gap-1 border border-outline-variant-30 bg-surface-container p-5 transition-colors duration-150 hover:border-outline"
          data-reveal={isInView}
          style={{ transitionDelay: isInView ? '180ms' : '0ms' }}
        >
          <span className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[1.5px] text-outline">
            <span
              className={`h-1.5 w-1.5 rounded-full ${uptimeVerified ? 'bg-tertiary' : 'bg-outline'}`}
              aria-hidden="true"
            />
            {uptime.eyebrow}
          </span>

          {uptimeVerified ? (
            <>
              <span className="font-heading text-[24px] font-bold tracking-[-1px] text-on-surface">
                {(uptimeState as Extract<UptimeState, { status: 'verified' }>).percent}%
              </span>
              <span className="font-body text-[11px] leading-[1.4] text-on-surface-variant">
                {(uptimeState as Extract<UptimeState, { status: 'verified' }>).windowLabel}
              </span>
              <span className="font-body text-[10px] leading-[1.4] text-outline">
                Updated{' '}
                {new Date(
                  (uptimeState as Extract<UptimeState, { status: 'verified' }>).updatedAt,
                ).toLocaleString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </>
          ) : (
            <span
              className="font-body text-[13px] leading-[1.4] text-on-surface-variant"
              data-testid="uptime-unavailable"
            >
              Uptime data unavailable
            </span>
          )}
        </a>
      </div>
    </section>
  );
}
