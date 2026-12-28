/**
 * Wave participation, derived from and checked against GitHub records.
 *
 * A contributor earns a Wave badge only through a piece of evidence that
 * GitHub itself vouches for:
 *
 *   - an issue in wraith-protocol/www, closed as completed, whose Wave comes
 *     from a `Wave N` / `wave-N` label or a `[Wave N]` title tag, and which is
 *     assigned to the contributor's GitHub ID; and
 *   - a merged pull request in the same repository, authored by that same
 *     GitHub ID, that closes the issue with a closing keyword.
 *
 * Issues closed as not planned (abandoned or carried over), open issues, and
 * work merged by someone other than the assignee earn no badge.
 */

export const EVIDENCE_REPO = 'wraith-protocol/www';
const REPO_URL = `https://github.com/${EVIDENCE_REPO}`;

export const ISSUE_URL = /^https:\/\/github\.com\/wraith-protocol\/www\/issues\/([1-9]\d*)$/;
export const PULL_URL = /^https:\/\/github\.com\/wraith-protocol\/www\/pull\/([1-9]\d*)$/;
export const WAVE_LABEL = /^Wave ([1-9]\d*)$/;

const LABEL_PATTERNS = [/^Wave ([1-9]\d*)$/, /^wave-([1-9]\d*)$/];
const TITLE_PATTERN = /^\[Wave ([1-9]\d*)\]/;
const CLOSING_REFERENCE =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:https:\/\/github\.com\/wraith-protocol\/www\/issues\/|wraith-protocol\/www#|#)([1-9]\d*)\b/gi;

export const issueUrl = (number) => `${REPO_URL}/issues/${number}`;
export const pullUrl = (number) => `${REPO_URL}/pull/${number}`;

/** The Wave an issue belongs to (`"Wave 9"`), or null when it names none or conflicting ones. */
export function waveOfIssue(issue) {
  const waves = new Set();
  for (const label of issue.labels ?? []) {
    const name = typeof label === 'string' ? label : label?.name;
    for (const pattern of LABEL_PATTERNS) {
      const match = pattern.exec(name ?? '');
      if (match) waves.add(Number(match[1]));
    }
  }
  const titleMatch = TITLE_PATTERN.exec(issue.title ?? '');
  if (titleMatch) waves.add(Number(titleMatch[1]));

  return waves.size === 1 ? `Wave ${[...waves][0]}` : null;
}

/** Issue numbers a pull request closes through a closing keyword in its title or body. */
export function closingReferences(pull) {
  const text = `${pull.title ?? ''}\n${pull.body ?? ''}`;
  return new Set([...text.matchAll(CLOSING_REFERENCE)].map((match) => Number(match[1])));
}

/**
 * Indexes the items of GitHub's `/repos/{repo}/issues?state=all` listing, which
 * returns issues and pull requests together.
 */
export function indexGithubItems(items) {
  const issues = new Map();
  const pulls = new Map();
  for (const item of items) {
    (item.pull_request ? pulls : issues).set(item.number, item);
  }
  return { issues, pulls };
}

/**
 * Explains why an evidence entry does not prove `wave` for `githubId`, or
 * returns null when GitHub's records back it.
 */
export function evidenceProblem(evidence, githubId, wave, index) {
  const issueNumber = Number(ISSUE_URL.exec(evidence?.issue ?? '')?.[1]);
  const pullNumber = Number(PULL_URL.exec(evidence?.pullRequest ?? '')?.[1]);
  if (!issueNumber) return `issue must be a ${REPO_URL}/issues/N URL`;
  if (!pullNumber) return `pullRequest must be a ${REPO_URL}/pull/N URL`;

  const issue = index.issues.get(issueNumber);
  if (!issue) return `issue #${issueNumber} was not found in ${EVIDENCE_REPO}`;
  if (issue.state !== 'closed' || issue.state_reason !== 'completed') {
    return `issue #${issueNumber} is not closed as completed`;
  }
  const issueWave = waveOfIssue(issue);
  if (issueWave !== wave) {
    return `issue #${issueNumber} belongs to ${issueWave ?? 'no Wave'}, not ${wave}`;
  }
  if (!(issue.assignees ?? []).some((assignee) => assignee.id === githubId)) {
    return `issue #${issueNumber} is not assigned to GitHub ID ${githubId}`;
  }

  const pull = index.pulls.get(pullNumber);
  if (!pull) return `pull request #${pullNumber} was not found in ${EVIDENCE_REPO}`;
  if (!pull.pull_request?.merged_at) return `pull request #${pullNumber} is not merged`;
  if (pull.user?.id !== githubId) {
    return `pull request #${pullNumber} is not authored by GitHub ID ${githubId}`;
  }
  if (!closingReferences(pull).has(issueNumber)) {
    return `pull request #${pullNumber} does not close issue #${issueNumber}`;
  }

  return null;
}

/** Waves of a source record that GitHub's records prove, in source order. */
export function verifiedWaves(record, index) {
  const waves = [];
  for (const entry of record.participation ?? []) {
    if (waves.includes(entry.wave)) continue;
    const proven = (entry.evidence ?? []).some(
      (evidence) => evidenceProblem(evidence, record.githubId, entry.wave, index) === null,
    );
    if (proven) waves.push(entry.wave);
  }
  return waves;
}

/** Every problem with a source file, checked against GitHub's records. */
export function verifyWaveSource(source, index) {
  const problems = [];
  for (const record of source) {
    for (const entry of record.participation ?? []) {
      for (const evidence of entry.evidence ?? []) {
        const problem = evidenceProblem(evidence, record.githubId, entry.wave, index);
        if (problem) problems.push(`${record.githubLogin} ${entry.wave}: ${problem}`);
      }
    }
  }
  return problems;
}

function waveNumber(wave) {
  return Number(WAVE_LABEL.exec(wave)?.[1] ?? 0);
}

/**
 * Builds the participation source from GitHub's records: one record per
 * contributor with at least one proven Wave, keyed by GitHub ID.
 */
export function deriveWaveParticipation(index) {
  const records = new Map();

  for (const pull of index.pulls.values()) {
    if (!pull.pull_request?.merged_at || !pull.user) continue;

    for (const issueNumber of closingReferences(pull)) {
      const issue = index.issues.get(issueNumber);
      if (!issue) continue;
      const wave = waveOfIssue(issue);
      if (!wave) continue;

      const evidence = { issue: issueUrl(issue.number), pullRequest: pullUrl(pull.number) };
      if (evidenceProblem(evidence, pull.user.id, wave, index) !== null) continue;

      const record = records.get(pull.user.id) ?? {
        githubId: pull.user.id,
        githubLogin: pull.user.login,
        participation: [],
      };
      records.set(pull.user.id, record);

      let entry = record.participation.find((item) => item.wave === wave);
      if (!entry) {
        entry = { wave, evidence: [] };
        record.participation.push(entry);
      }
      if (!entry.evidence.some((item) => item.issue === evidence.issue)) {
        entry.evidence.push(evidence);
      }
    }
  }

  const issueNumberOf = (item) => Number(ISSUE_URL.exec(item.issue)?.[1]);
  for (const record of records.values()) {
    record.participation.sort((a, b) => waveNumber(a.wave) - waveNumber(b.wave));
    for (const entry of record.participation) {
      entry.evidence.sort((a, b) => issueNumberOf(a) - issueNumberOf(b));
    }
  }

  return [...records.values()].sort((a, b) => a.githubId - b.githubId);
}
