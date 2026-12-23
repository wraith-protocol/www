import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  WAVE_EVIDENCE_URL,
  buildContributorLeaderboard,
  fetchAllContributors,
  verifiedWaves,
} from '../../scripts/gen-contributors.mjs';
import contributorsData from '../data/contributors.json';
import waveSourceData from '../data/contributors-wave-source.json';
import { ContributorCard, type Contributor } from '../pages/Contributors';
import fixture from './fixtures/contributors-wave.fixture.json';

describe('contributor Wave fixture', () => {
  it('paginates, applies opt-outs and joins renamed identities by GitHub ID', async () => {
    const responses = fixture.pages.map(
      (page, index) =>
        new Response(JSON.stringify(page), {
          status: 200,
          headers:
            index === 0
              ? {
                  link: `<${fixture.nextUrl}>; rel="next"`,
                }
              : {},
        }),
    );
    const fetchMock = vi.fn(async () => responses.shift() as Response);

    const contributors = await fetchAllContributors(fetchMock);
    const leaderboard = buildContributorLeaderboard(
      contributors,
      fixture.waveSource,
      fixture.optOut,
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(leaderboard).toEqual([
      {
        username: 'ghost',
        avatar: 'https://avatars.example/ghost',
        profile: 'https://github.example/ghost',
        prCount: 10,
        waves: ['Wave 1'],
      },
      {
        username: 'renamed-new',
        avatar: 'https://avatars.example/renamed-new',
        profile: 'https://github.example/renamed-new',
        prCount: 5,
        waves: ['Wave 2'],
      },
      {
        username: 'no-source',
        avatar: 'https://avatars.example/no-source',
        profile: 'https://github.example/no-source',
        prCount: 1,
        waves: [],
      },
    ]);
  });

  it('renders the fixture counts and badges from the source records', () => {
    const leaderboard = buildContributorLeaderboard(
      fixture.pages.flat(),
      fixture.waveSource,
      fixture.optOut,
    ) as Contributor[];

    render(
      <>
        {leaderboard.map((contributor) => (
          <ContributorCard key={contributor.username} contributor={contributor} />
        ))}
      </>,
    );

    for (const contributor of leaderboard) {
      const link = screen.getByRole('link', { name: new RegExp(contributor.username, 'i') });
      expect(within(link).getByText(String(contributor.prCount))).toBeInTheDocument();

      for (const wave of contributor.waves) {
        expect(within(link).getByText(wave)).toBeInTheDocument();
      }

      if (contributor.waves.length === 0) {
        expect(within(link).queryByText(/Wave/)).not.toBeInTheDocument();
      }
    }
  });

  it('omits a badge when the Wave has no evidence or evidence outside wraith-protocol', () => {
    const [record] = fixture.waveSource.filter((r) => r.githubLogin === 'no-source');
    expect(verifiedWaves(record!)).toEqual([]);

    for (const url of [
      'https://github.com/wraith-protocol/www/pull/12',
      'https://github.com/wraith-protocol/sdk/issues/7',
    ]) {
      expect(WAVE_EVIDENCE_URL.test(url), url).toBe(true);
    }
    for (const url of [
      'https://github.com/someone-else/www/pull/12',
      'https://github.com/wraith-protocol/www/pull/0',
      'https://github.com/wraith-protocol/www/commits/main',
      'http://github.com/wraith-protocol/www/pull/12',
      'https://github.com/wraith-protocol/www/pull/12#discussion',
    ]) {
      expect(WAVE_EVIDENCE_URL.test(url), url).toBe(false);
    }
  });

  it('ships a Wave badge only where the source record carries evidence for it', () => {
    const waveSource = waveSourceData as Parameters<typeof verifiedWaves>[0][];
    const sourceById = new Map(waveSource.map((record) => [record.githubId, record]));

    for (const contributor of contributorsData as Contributor[]) {
      const githubId = Number(contributor.avatar.match(/\/u\/(\d+)/)?.[1]);
      const source = sourceById.get(githubId);
      const expected = source ? verifiedWaves(source) : [];
      expect(contributor.waves, contributor.username).toEqual(expected);
    }
  });
});
