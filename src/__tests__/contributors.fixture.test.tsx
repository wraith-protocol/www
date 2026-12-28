import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  buildContributorLeaderboard,
  fetchAllContributors,
  pinOptOuts,
  regenerate,
} from '../../scripts/gen-contributors.mjs';
import {
  closingReferences,
  deriveWaveParticipation,
  evidenceProblem,
  indexGithubItems,
  verifiedWaves,
  verifyWaveSource,
  waveOfIssue,
} from '../../scripts/wave-participation.mjs';
import contributorsData from '../data/contributors.json';
import optOutPinsData from '../data/contributors-optout-ids.json';
import waveSourceData from '../data/contributors-wave-source.json';
import { ContributorCard, type Contributor } from '../pages/Contributors';
import fixture from './fixtures/contributors-wave.fixture.json';

type WaveRecord = (typeof fixture.waveSource)[number];

const githubIndex = indexGithubItems(fixture.githubItems);
const issue = (n: number) => `https://github.com/wraith-protocol/www/issues/${n}`;
const pull = (n: number) => `https://github.com/wraith-protocol/www/pull/${n}`;

describe('contributor Wave fixture', () => {
  it('paginates, applies opt-outs and joins renamed identities by GitHub ID', async () => {
    const responses = fixture.pages.map(
      (page, index) =>
        new Response(JSON.stringify(page), {
          status: 200,
          headers: index === 0 ? { link: `<${fixture.nextUrl}>; rel="next"` } : {},
        }),
    );
    const fetchMock = vi.fn(async () => responses.shift() as Response);

    const contributors = await fetchAllContributors(fetchMock);
    const leaderboard = buildContributorLeaderboard(
      contributors,
      fixture.waveSource,
      fixture.optOut,
      githubIndex,
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(leaderboard).toEqual([
      {
        username: 'ghost',
        avatar: 'https://avatars.example/ghost',
        profile: 'https://github.example/ghost',
        prCount: 10,
        waves: ['Wave 8'],
      },
      {
        username: 'renamed-new',
        avatar: 'https://avatars.example/renamed-new',
        profile: 'https://github.example/renamed-new',
        prCount: 5,
        waves: ['Wave 9'],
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

  it('renders the fixture counts and only the proven badges', () => {
    const leaderboard = buildContributorLeaderboard(
      fixture.pages.flat(),
      fixture.waveSource,
      fixture.optOut,
      githubIndex,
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
});

describe('Wave evidence verification', () => {
  it('reads the Wave from a label or a title tag, and refuses conflicting ones', () => {
    expect(waveOfIssue({ title: 'x', labels: [{ name: 'wave-8' }] })).toBe('Wave 8');
    expect(waveOfIssue({ title: 'x', labels: [{ name: 'Wave 11' }] })).toBe('Wave 11');
    expect(waveOfIssue({ title: '[Wave 10][Carryover] x', labels: [] })).toBe('Wave 10');
    expect(waveOfIssue({ title: '[Wave 9] x', labels: [{ name: 'Wave 9' }] })).toBe('Wave 9');
    expect(waveOfIssue({ title: '[Wave 9] x', labels: [{ name: 'Wave 10' }] })).toBeNull();
    expect(waveOfIssue({ title: 'x', labels: [{ name: 'Stellar Wave' }] })).toBeNull();
  });

  it('reads only closing keywords as a PR closing an issue', () => {
    expect([...closingReferences({ title: 't', body: 'Closes #1, fixes #2' })]).toEqual([1, 2]);
    expect([...closingReferences({ title: 't', body: 'Resolves wraith-protocol/www#3' })]).toEqual([
      3,
    ]);
    expect(closingReferences({ title: 't', body: 'Related to #6, see #7' }).size).toBe(0);
  });

  it.each([
    [
      'accepts a completed issue and a merged PR by the same GitHub ID',
      10137,
      'Wave 8',
      1,
      10,
      null,
    ],
    ['a renamed account by its GitHub ID', 202, 'Wave 9', 2, 11, null],
    ['an issue closed as not planned', 404, 'Wave 8', 3, 12, 'not closed as completed'],
    [
      'an issue assigned to another GitHub ID',
      404,
      'Wave 9',
      2,
      11,
      'not assigned to GitHub ID 404',
    ],
    ['an issue from another Wave', 404, 'Wave 10', 1, 10, 'belongs to Wave 8, not Wave 10'],
    ['a PR that was never merged', 404, 'Wave 11', 4, 13, 'is not merged'],
    ['a PR by another GitHub ID', 404, 'Wave 12', 5, 14, 'not authored by GitHub ID 404'],
    ['a PR that only mentions the issue', 404, 'Wave 12', 6, 15, 'does not close issue #6'],
    ['an issue that is still open', 404, 'Wave 12', 7, 15, 'not closed as completed'],
    ['an unknown issue', 404, 'Wave 12', 99, 15, 'issue #99 was not found'],
  ])('rejects %s', (_label, githubId, wave, issueNumber, pullNumber, expected) => {
    const problem = evidenceProblem(
      { issue: issue(issueNumber), pullRequest: pull(pullNumber) },
      githubId,
      wave,
      githubIndex,
    );
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toContain(expected);
  });

  it('rejects evidence outside wraith-protocol/www', () => {
    for (const evidence of [
      { issue: 'https://github.com/someone-else/www/issues/1', pullRequest: pull(10) },
      { issue: issue(1), pullRequest: 'https://github.com/wraith-protocol/sdk/pull/10' },
      { issue: issue(1) },
    ]) {
      expect(evidenceProblem(evidence, 10137, 'Wave 8', githubIndex)).not.toBeNull();
    }
  });

  it('gives no badge where every piece of evidence fails', () => {
    const record = fixture.waveSource.find((r) => r.githubLogin === 'no-source') as WaveRecord;
    expect(verifiedWaves(record, githubIndex)).toEqual([]);
    expect(verifyWaveSource([record], githubIndex)).toHaveLength(7);
  });

  it('derives participation only from evidence that passes every check', () => {
    expect(deriveWaveParticipation(githubIndex)).toEqual([
      {
        githubId: 202,
        githubLogin: 'renamed-new',
        participation: [{ wave: 'Wave 9', evidence: [{ issue: issue(2), pullRequest: pull(11) }] }],
      },
      {
        githubId: 10137,
        githubLogin: 'ghost',
        participation: [{ wave: 'Wave 8', evidence: [{ issue: issue(1), pullRequest: pull(10) }] }],
      },
    ]);
  });
});

describe('shipped contributor data', () => {
  const waveSource = waveSourceData as WaveRecord[];
  const sourceById = new Map(waveSource.map((record) => [record.githubId, record]));

  it('lists traceable issue and PR evidence for every Wave in the source', () => {
    expect(waveSource.length).toBeGreaterThan(0);
    for (const record of waveSource) {
      expect(record.participation.length, record.githubLogin).toBeGreaterThan(0);
      for (const entry of record.participation) {
        expect(entry.evidence.length, `${record.githubLogin} ${entry.wave}`).toBeGreaterThan(0);
      }
    }
  });

  it('ships a badge exactly where the source records a Wave for that GitHub ID', () => {
    for (const contributor of contributorsData as Contributor[]) {
      const githubId = Number(contributor.avatar.match(/\/u\/(\d+)/)?.[1]);
      expect(githubId, contributor.username).toBeGreaterThan(0);
      const expected = sourceById.get(githubId)?.participation.map((entry) => entry.wave) ?? [];
      expect(contributor.waves, contributor.username).toEqual(expected);
    }
  });
});

describe('opt-outs across a GitHub rename', () => {
  const RENAMED_ID = 202;
  const contributor = (login: string) => ({
    id: RENAMED_ID,
    login,
    avatar_url: `https://avatars.example/${login}`,
    html_url: `https://github.example/${login}`,
    contributions: 4,
  });
  const visible = {
    id: 10137,
    login: 'ghost',
    avatar_url: 'https://avatars.example/ghost',
    html_url: 'https://github.example/ghost',
    contributions: 9,
  };
  const githubItems = (login: string) => [
    {
      number: 1,
      title: '[Wave 9] Validate content',
      labels: [],
      state: 'closed',
      state_reason: 'completed',
      assignees: [{ id: RENAMED_ID, login }],
      user: { id: 1, login: 'maintainer' },
    },
    {
      number: 10,
      title: 'fix: validate content',
      body: 'Closes #1',
      labels: [],
      state: 'closed',
      user: { id: RENAMED_ID, login },
      pull_request: { merged_at: '2026-10-02T00:00:00Z' },
    },
  ];
  const run = (
    login: string,
    optOutList: string[],
    previousPins: Array<{ githubId: number; logins: string[] }>,
  ) =>
    regenerate({
      contributors: [visible, contributor(login)],
      items: githubItems(login),
      optOutList,
      previousPins,
    });
  const usernames = (result: ReturnType<typeof run>) =>
    result.leaderboard.map((entry: Contributor) => entry.username);

  it('pins the GitHub ID while the account still uses the opted-out login', () => {
    const before = run('old-login', ['old-login'], []);

    expect(usernames(before)).toEqual(['ghost']);
    expect(before.optOutPins).toEqual([{ githubId: RENAMED_ID, logins: ['old-login'] }]);
    expect(before.waveSource).toEqual([]);
  });

  it('keeps the profile hidden after a rename when only the new login reaches the API', () => {
    const before = run('old-login', ['old-login'], []);
    const after = run('new-login', ['old-login'], before.optOutPins);

    expect(usernames(after)).toEqual(['ghost']);
    expect(after.waveSource.map((record: WaveRecord) => record.githubId)).not.toContain(RENAMED_ID);
    expect(after.optOutPins).toEqual([
      { githubId: RENAMED_ID, logins: ['new-login', 'old-login'] },
    ]);
  });

  it('would show the profile again without the pinned ID', () => {
    const after = run('new-login', ['old-login'], []);
    expect(usernames(after)).toContain('new-login');
  });

  it('lets the account back in once its logins leave the opt-out list', () => {
    const before = run('old-login', ['old-login'], []);
    const optedBackIn = run('new-login', [], before.optOutPins);

    expect(usernames(optedBackIn)).toEqual(['ghost', 'new-login']);
    expect(optedBackIn.optOutPins).toEqual([]);
    expect(optedBackIn.leaderboard[1].waves).toEqual(['Wave 9']);
  });

  it('pins an opt-out seen only as a PR author in the Wave evidence', () => {
    const pins = pinOptOuts(['wave-only'], [], [{ id: 77, login: 'Wave-Only' }]);
    expect(pins).toEqual([{ githubId: 77, logins: ['wave-only'] }]);
  });
});

describe('shipped opt-outs', () => {
  it('keeps every pinned GitHub ID off the leaderboard and out of the Wave source', () => {
    const pinnedIds = new Set(
      (optOutPinsData as Array<{ githubId: number }>).map((pin) => pin.githubId),
    );
    for (const contributor of contributorsData as Contributor[]) {
      const githubId = Number(contributor.avatar.match(/\/u\/(\d+)/)?.[1]);
      expect(pinnedIds.has(githubId), contributor.username).toBe(false);
    }
    for (const record of waveSourceData as WaveRecord[]) {
      expect(pinnedIds.has(record.githubId), record.githubLogin).toBe(false);
    }
  });
});
