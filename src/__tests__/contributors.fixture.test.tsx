import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  buildContributorLeaderboard,
  fetchAllContributors,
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

  it('matches the shipped leaderboard to the verified participation source', () => {
    const sourceByLogin = new Map(
      waveSourceData.map((record) => [record.githubLogin.toLowerCase(), record]),
    );
    const leaderboardByLogin = new Map(
      (contributorsData as Contributor[]).map((contributor) => [
        contributor.username.toLowerCase(),
        contributor,
      ]),
    );

    expect(sourceByLogin.has('ghost')).toBe(false);
    expect(sourceByLogin.size).toBe(leaderboardByLogin.size);

    for (const contributor of contributorsData as Contributor[]) {
      const source = sourceByLogin.get(contributor.username.toLowerCase());
      expect(source, `Missing wave source for ${contributor.username}`).toBeDefined();
      expect(contributor.waves).toEqual(source?.waves);

      const githubId = Number(contributor.avatar.match(/\/u\/(\d+)/)?.[1]);
      expect(githubId).toBe(source?.githubId);
    }

    for (const record of waveSourceData) {
      expect(leaderboardByLogin.has(record.githubLogin.toLowerCase())).toBe(true);
    }
  });
});
