import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OPTOUT_FILE = path.join(__dirname, '../src/data/contributors-optout.json');
const WAVE_SOURCE_FILE = path.join(__dirname, '../src/data/contributors-wave-source.json');
const OUTPUT_FILE = path.join(__dirname, '../src/data/contributors.json');
const CONTRIBUTORS_API_URL =
  'https://api.github.com/repos/wraith-protocol/www/contributors?per_page=100';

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

export async function fetchAllContributors(fetchImpl = fetch) {
  const contributors = [];
  const seenUrls = new Set();
  let url = CONTRIBUTORS_API_URL;

  while (url) {
    if (seenUrls.has(url)) {
      throw new Error(`GitHub contributors pagination repeated URL: ${url}`);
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
      throw new Error('GitHub contributors API returned a non-array response');
    }

    contributors.push(...page);
    url = getNextPageUrl(res.headers.get('link'));
  }

  return contributors;
}

export const WAVE_EVIDENCE_URL =
  /^https:\/\/github\.com\/wraith-protocol\/[A-Za-z0-9._-]+\/(?:pull|issues)\/[1-9]\d*$/;
export const WAVE_LABEL = /^Wave (0|[1-9]\d*)$/;

/**
 * Returns the Wave labels a source record can prove. A Wave counts only when
 * it lists at least one GitHub PR or issue in the wraith-protocol org; a Wave
 * without evidence gets no badge.
 */
export function verifiedWaves(record) {
  const waves = [];

  for (const entry of record.participation ?? []) {
    const evidence = (entry.evidence ?? []).filter(
      (ref) => typeof ref?.url === 'string' && WAVE_EVIDENCE_URL.test(ref.url),
    );
    if (WAVE_LABEL.test(entry.wave) && evidence.length > 0 && !waves.includes(entry.wave)) {
      waves.push(entry.wave);
    }
  }

  return waves;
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

export function buildContributorLeaderboard(contributors, waveSource, optOutList) {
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
        waves: sourceRecord ? verifiedWaves(sourceRecord) : [],
      };
    })
    .sort(
      (left, right) =>
        right.prCount - left.prCount ||
        normalizeUsername(left.username).localeCompare(normalizeUsername(right.username)),
    );
}

async function run() {
  try {
    const [optOutData, waveSourceData] = await Promise.all([
      fs.readFile(OPTOUT_FILE, 'utf-8'),
      fs.readFile(WAVE_SOURCE_FILE, 'utf-8'),
    ]);
    const optOutList = JSON.parse(optOutData);
    const waveSource = JSON.parse(waveSourceData);

    console.log('Fetching contributors from GitHub API...');
    const contributors = await fetchAllContributors();
    const leaderboard = buildContributorLeaderboard(contributors, waveSource, optOutList);

    await fs.writeFile(OUTPUT_FILE, JSON.stringify(leaderboard, null, 2), 'utf-8');
    console.log(
      `Successfully generated contributors.json with ${leaderboard.length} contributors.`,
    );
  } catch (error) {
    console.error('Error generating contributors:', error);
    process.exitCode = 1;
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  await run();
}
