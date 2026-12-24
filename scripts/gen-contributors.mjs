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
 * Joins contributors to the Wave source by GitHub ID. A Wave appears only when
 * `githubIndex` (GitHub's issue and pull request records) proves it for that
 * same ID; see wave-participation.mjs for the rules.
 */
export function buildContributorLeaderboard(contributors, waveSource, optOutList, githubIndex) {
  const waveSourceByGithubId = indexWaveSource(waveSource);
  const optOutSet = new Set(optOutList.map(normalizeUsername));

  return contributors
    .filter((contributor) => {
      const sourceRecord = waveSourceByGithubId.get(contributor.id);
      const usernames = [contributor.login, sourceRecord?.githubLogin];

      return !usernames.some((username) => username && optOutSet.has(normalizeUsername(username)));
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

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf-8'));
}

async function check() {
  const waveSource = await readJson(WAVE_SOURCE_FILE);
  const githubIndex = indexGithubItems(await fetchAllIssuesAndPulls());

  const problems = verifyWaveSource(waveSource, githubIndex);
  const derived = JSON.stringify(deriveWaveParticipation(githubIndex));
  const stale = derived !== JSON.stringify(waveSource);

  for (const problem of problems) console.error(`✖ ${problem}`);
  if (stale) {
    console.error(
      '✖ contributors-wave-source.json differs from GitHub; run pnpm generate:contributors',
    );
  }
  if (problems.length > 0 || stale) {
    process.exitCode = 1;
    return;
  }
  console.log(`✔ Every Wave in contributors-wave-source.json is backed by ${EVIDENCE_REPO}.`);
}

async function generate() {
  const optOutList = await readJson(OPTOUT_FILE);

  console.log('Fetching contributors, issues and pull requests from GitHub API...');
  const [contributors, items] = await Promise.all([
    fetchAllContributors(),
    fetchAllIssuesAndPulls(),
  ]);
  const githubIndex = indexGithubItems(items);
  const waveSource = deriveWaveParticipation(githubIndex);
  const leaderboard = buildContributorLeaderboard(
    contributors,
    waveSource,
    optOutList,
    githubIndex,
  );

  await fs.writeFile(WAVE_SOURCE_FILE, `${JSON.stringify(waveSource, null, 2)}\n`, 'utf-8');
  await fs.writeFile(OUTPUT_FILE, `${JSON.stringify(leaderboard, null, 2)}\n`, 'utf-8');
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
