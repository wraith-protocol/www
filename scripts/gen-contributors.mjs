import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE_REPO,
  deriveWaveParticipation,
  indexGithubItems,
  verifiedWaves,
  verifyWaveSource,
} from './wave-participation.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OPTOUT_FILE = path.join(__dirname, '../src/data/contributors-optout.json');
const OPTOUT_IDS_FILE = path.join(__dirname, '../src/data/contributors-optout-ids.json');
const WAVE_SOURCE_FILE = path.join(__dirname, '../src/data/contributors-wave-source.json');
const OUTPUT_FILE = path.join(__dirname, '../src/data/contributors.json');
const CONTRIBUTORS_API_URL = `https://api.github.com/repos/${EVIDENCE_REPO}/contributors?per_page=100`;
const ISSUES_API_URL = `https://api.github.com/repos/${EVIDENCE_REPO}/issues?state=all&per_page=100`;

function normalizeUsername(username) {
  return username.toLowerCase();
}

function getNextPageUrl(linkHeader) {
  if (!linkHeader) return null;

  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>;\s*rel="([^"]+)"/);
    if (match?.[2]?.split(/\s+/).includes('next')) {
      return match[1];
    }
  }

  return null;
}

async function fetchAllPages(startUrl, label, fetchImpl) {
  const items = [];
  const seenUrls = new Set();
  let url = startUrl;

  while (url) {
    if (seenUrls.has(url)) {
      throw new Error(`GitHub ${label} pagination repeated URL: ${url}`);
    }
    seenUrls.add(url);

    const res = await fetchImpl(url, {
      headers: {
        'User-Agent': 'Node-Fetch',
        ...(process.env.GITHUB_TOKEN
          ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
          : {}),
      },
    });

    if (!res.ok) {
      throw new Error(`GitHub API returned ${res.status} ${res.statusText}`);
    }

    const page = await res.json();
    if (!Array.isArray(page)) {
      throw new Error(`GitHub ${label} API returned a non-array response`);
    }

    items.push(...page);
    url = getNextPageUrl(res.headers.get('link'));
  }

  return items;
}

export function fetchAllContributors(fetchImpl = fetch) {
  return fetchAllPages(CONTRIBUTORS_API_URL, 'contributors', fetchImpl);
}

/** Issues and pull requests of the evidence repository, as one listing. */
export function fetchAllIssuesAndPulls(fetchImpl = fetch) {
  return fetchAllPages(ISSUES_API_URL, 'issues', fetchImpl);
}

function indexWaveSource(waveSource) {
  const byGithubId = new Map();

  for (const record of waveSource) {
    if (!Number.isInteger(record.githubId) || record.githubId <= 0) {
      throw new Error(`Invalid githubId in wave source record: ${record.githubId}`);
    }
    if (byGithubId.has(record.githubId)) {
      throw new Error(`Duplicate githubId in wave source: ${record.githubId}`);
    }
    byGithubId.set(record.githubId, record);
  }

  return byGithubId;
}

/**
 * Pins each opted-out login to the GitHub ID behind it, so the opt-out
 * survives a rename: GitHub IDs never change, logins do.
 *
 * `identities` are the `{ id, login }` pairs seen in this run. An opt-out
 * login that matches one of them records that ID; IDs pinned in earlier runs
 * are kept, with every login seen for them. A pin lasts only while at least
 * one of its logins is still on the opt-out list, so removing the login from
 * contributors-optout.json opts the person back in.
 */
export function pinOptOuts(optOutList, previousPins, identities) {
  const optOutSet = new Set(optOutList.map(normalizeUsername));
  const loginsById = new Map();

  for (const pin of previousPins) {
    loginsById.set(pin.githubId, new Set(pin.logins.map(normalizeUsername)));
  }
  for (const { id, login } of identities) {
    if (!Number.isInteger(id) || !login) continue;
    const known = loginsById.get(id);
    if (known) known.add(normalizeUsername(login));
    else if (optOutSet.has(normalizeUsername(login))) {
      loginsById.set(id, new Set([normalizeUsername(login)]));
    }
  }

  return [...loginsById]
    .filter(([, logins]) => [...logins].some((login) => optOutSet.has(login)))
    .map(([githubId, logins]) => ({ githubId, logins: [...logins].sort() }))
    .sort((a, b) => a.githubId - b.githubId);
}

/** Whether a GitHub account is opted out, by its pinned ID or its current login. */
function optOutMatcher(optOutList, pins) {
  const optOutSet = new Set(optOutList.map(normalizeUsername));
  const pinnedIds = new Set(pins.map((pin) => pin.githubId));
  return (id, login) =>
    pinnedIds.has(id) || Boolean(login && optOutSet.has(normalizeUsername(login)));
}

/**
 * Joins contributors to the Wave source by GitHub ID and drops opted-out
 * accounts. A Wave appears only when `githubIndex` (GitHub's issue and pull
 * request records) proves it for that same ID; see wave-participation.mjs.
 */
export function buildContributorLeaderboard(
  contributors,
  waveSource,
  optOutList,
  githubIndex,
  optOutPins = [],
) {
  const waveSourceByGithubId = indexWaveSource(waveSource);
  const isOptedOut = optOutMatcher(optOutList, optOutPins);

  return contributors
    .filter((contributor) => {
      const sourceRecord = waveSourceByGithubId.get(contributor.id);
      return !(
        isOptedOut(contributor.id, contributor.login) ||
        isOptedOut(contributor.id, sourceRecord?.githubLogin)
      );
    })
    .map((contributor) => {
      const sourceRecord = waveSourceByGithubId.get(contributor.id);

      return {
        username: contributor.login,
        avatar: contributor.avatar_url,
        profile: contributor.html_url,
        prCount: contributor.contributions,
        waves: sourceRecord ? verifiedWaves(sourceRecord, githubIndex) : [],
      };
    })
    .sort(
      (left, right) =>
        right.prCount - left.prCount ||
        normalizeUsername(left.username).localeCompare(normalizeUsername(right.username)),
    );
}

/**
 * One regeneration from GitHub's current responses. `previousPins` is the
 * committed contributors-optout-ids.json; the returned `optOutPins` replace it.
 *
 * @param {{
 *   contributors: any[];
 *   items: any[];
 *   optOutList: string[];
 *   previousPins?: Array<{ githubId: number; logins: string[] }>;
 * }} input
 */
export function regenerate({ contributors, items, optOutList, previousPins = [] }) {
  const githubIndex = indexGithubItems(items);
  const derived = deriveWaveParticipation(githubIndex);
  const optOutPins = pinOptOuts(optOutList, previousPins, [
    ...contributors.map((contributor) => ({ id: contributor.id, login: contributor.login })),
    ...derived.map((record) => ({ id: record.githubId, login: record.githubLogin })),
  ]);
  const isOptedOut = optOutMatcher(optOutList, optOutPins);
  const waveSource = derived.filter((record) => !isOptedOut(record.githubId, record.githubLogin));
  const leaderboard = buildContributorLeaderboard(
    contributors,
    waveSource,
    optOutList,
    githubIndex,
    optOutPins,
  );

  return { waveSource, leaderboard, optOutPins };
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8'));
  } catch (error) {
    if (fallback !== undefined && error?.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function writeJson(file, data) {
  await fs.writeFile(file, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
}

async function check() {
  const [waveSource, optOutList, previousPins, contributors, items] = await Promise.all([
    readJson(WAVE_SOURCE_FILE),
    readJson(OPTOUT_FILE),
    readJson(OPTOUT_IDS_FILE, []),
    fetchAllContributors(),
    fetchAllIssuesAndPulls(),
  ]);
  const githubIndex = indexGithubItems(items);

  const problems = verifyWaveSource(waveSource, githubIndex);
  const expected = regenerate({ contributors, items, optOutList, previousPins });
  const stale =
    JSON.stringify(expected.waveSource) !== JSON.stringify(waveSource) ||
    JSON.stringify(expected.optOutPins) !== JSON.stringify(previousPins);

  for (const problem of problems) console.error(`✖ ${problem}`);
  if (stale) {
    console.error(
      '✖ contributors-wave-source.json or contributors-optout-ids.json differs from GitHub; ' +
        'run pnpm generate:contributors',
    );
  }
  if (problems.length > 0 || stale) {
    process.exitCode = 1;
    return;
  }
  console.log(`✔ Every Wave in contributors-wave-source.json is backed by ${EVIDENCE_REPO}.`);
}

async function generate() {
  const [optOutList, previousPins] = await Promise.all([
    readJson(OPTOUT_FILE),
    readJson(OPTOUT_IDS_FILE, []),
  ]);

  console.log('Fetching contributors, issues and pull requests from GitHub API...');
  const [contributors, items] = await Promise.all([
    fetchAllContributors(),
    fetchAllIssuesAndPulls(),
  ]);
  const { waveSource, leaderboard, optOutPins } = regenerate({
    contributors,
    items,
    optOutList,
    previousPins,
  });

  await writeJson(WAVE_SOURCE_FILE, waveSource);
  await writeJson(OPTOUT_IDS_FILE, optOutPins);
  await writeJson(OUTPUT_FILE, leaderboard);
  console.log(
    `Successfully generated contributors.json with ${leaderboard.length} contributors ` +
      `and Wave evidence for ${waveSource.length} GitHub accounts.`,
  );
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    await (process.argv.includes('--check') ? check() : generate());
  } catch (error) {
    console.error('Error generating contributors:', error);
    process.exitCode = 1;
  }
}
