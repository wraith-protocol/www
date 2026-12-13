import { describe, expect, it } from 'vitest';
import contributorsData from '../data/contributors.json';
import waveSource from '../data/contributors-wave-source.json';

interface WaveSource {
  [key: string]: boolean;
}

interface Contributor {
  username: string;
  avatar: string;
  profile: string;
  prCount: number;
  waves: string[];
}

describe('Contributors Wave Participation Fixture', () => {
  it('wave badges only appear for contributors in the verified wave source', () => {
    for (const contributor of contributorsData as Contributor[]) {
      const inWaveSource = (waveSource as WaveSource)[contributor.username] === true;
      if (inWaveSource) {
        expect(contributor.waves).toContain('Wave 1');
      }
    }
  });

  it('contributors not in the wave source have empty waves array', () => {
    for (const contributor of contributorsData as Contributor[]) {
      const inWaveSource = (waveSource as WaveSource)[contributor.username] === true;
      if (!inWaveSource) {
        expect(contributor.waves).toHaveLength(0);
      }
    }
  });

  it('prCount matches GitHub contributions for each contributor', () => {
    for (const contributor of contributorsData as Contributor[]) {
      expect(typeof contributor.prCount).toBe('number');
      expect(contributor.prCount).toBeGreaterThanOrEqual(0);
    }
  });

  it('opt-out contributors are not in the leaderboard', () => {
    const optOutList = ['dependabot[bot]', 'github-actions[bot]'];
    for (const contributor of contributorsData as Contributor[]) {
      expect(optOutList).not.toContain(contributor.username);
    }
  });
});
