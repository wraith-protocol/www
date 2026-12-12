import { describe, expect, it } from 'vitest';
import { parseStatusPayload } from '../hooks/useStatus';

const stellarComponent = {
  id: 'stellar',
  name: 'Stellar',
  status: 'operational',
  uptime90Days: [1, 0.5, 0],
  latencyMs: 120,
};

describe('parseStatusPayload', () => {
  it('accepts a valid payload and derives the overall status', () => {
    const data = parseStatusPayload({
      components: [
        stellarComponent,
        { ...stellarComponent, id: 'evm', name: 'EVM', status: 'degraded' },
      ],
    });

    expect(data.overall).toBe('degraded');
    expect(data.components).toHaveLength(2);
    expect(data.incidents.length).toBeGreaterThan(0);
  });

  it('rejects a payload without a components array', () => {
    expect(() => parseStatusPayload({})).toThrowError(/components/);
  });

  it('rejects a payload that is missing Stellar', () => {
    expect(() =>
      parseStatusPayload({ components: [{ ...stellarComponent, name: 'Something else' }] }),
    ).toThrowError(/Stellar/);
  });

  it('rejects a component with an invalid shape', () => {
    expect(() =>
      parseStatusPayload({ components: [{ ...stellarComponent, latencyMs: 'fast' }] }),
    ).toThrowError(/latency/);
  });
});
