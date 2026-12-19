// Mirrors the upstream bug issues Proofwatch works on into our fork's Issues.
//
// The crew only ever reads upstream and only ever writes the fork, so every
// write goes through assertWriteAllowed(). Plain Node ESM on purpose: no
// dependencies beyond global fetch, so it runs with `node scripts/mirror-issues.mjs`.
import { pathToFileURL } from 'node:url';

export const UPSTREAM = 'arrow-py/arrow';
export const FORK = 'vickman787/arrow';

const API = 'https://api.github.com';
const MIRROR_LABEL = 'proofwatch-mirror';
const PER_PAGE = 100;
const MARKER_PATTERN = /proofwatch-mirror: (\S+?) -->/g;

/**
 * The HTML comment we append to every mirror so later runs can tell which
 * upstream issue it came from.
 */
export function mirrorMarker(upstreamUrl) {
  return `<!-- proofwatch-mirror: ${upstreamUrl} -->`;
}

/**
 * The fork issue body: provenance line, the upstream description, the marker.
 */
export function buildMirrorBody(issue) {
  const description = typeof issue.body === 'string' && issue.body.trim() !== '' ? issue.body : '_No description provided._';
  return [
    `Mirrored from ${issue.html_url} for the Proofwatch night shift. Fixes land as draft PRs on this fork only; nothing is posted upstream.`,
    '',
    description,
    '',
    mirrorMarker(issue.html_url)
  ].join('\n');
}

/**
 * The single write guard: refuses any repository other than the fork.
 */
export function assertWriteAllowed(repoSlug) {
  if (typeof repoSlug !== 'string' || repoSlug.toLowerCase() !== FORK.toLowerCase()) {
    throw new Error(`Refusing to write outside the fork ${FORK} (asked for ${String(repoSlug)}); upstream is read-only.`);
  }
}

function markersIn(body) {
  if (typeof body !== 'string') return [];
  // A fresh global regex per call keeps matchAll's lastIndex bookkeeping local.
  return [...body.matchAll(new RegExp(MARKER_PATTERN.source, 'g'))].map((match) => match[1]);
}

async function requestJson({ fetchFn, url, token, method = 'GET', payload }) {
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'proofwatch-mirror'
  };
  if (token) headers.authorization = `Bearer ${token}`;
  if (payload !== undefined) headers['content-type'] = 'application/json';

  const init = { method, headers };
  if (payload !== undefined) init.body = JSON.stringify(payload);

  const response = await fetchFn(url, init);
  if (!response.ok) {
    const path = new URL(url).pathname;
    throw new Error(`${method} ${path} failed with status ${response.status}`);
  }
  return response.json();
}

async function listIssues({ fetchFn, token, repoSlug, labels, state }) {
  const issues = [];
  for (let page = 1; ; page += 1) {
    const query = new URLSearchParams({
      labels,
      state,
      per_page: String(PER_PAGE),
      page: String(page)
    });
    const url = `${API}/repos/${repoSlug}/issues?${query}`;
    const pageItems = await requestJson({ fetchFn, url, token });
    if (!Array.isArray(pageItems)) {
      throw new Error(`GET ${new URL(url).pathname} did not return a list of issues`);
    }
    issues.push(...pageItems);
    if (pageItems.length < PER_PAGE) break;
  }
  return issues;
}

/**
 * Copies open upstream bug issues into the fork's Issues, skipping mirrors
 * that already exist. Dry run unless `apply` is true.
 */
export async function mirrorIssues({
  fetchFn = fetch,
  token,
  apply = false,
  log = console.log,
  upstream = UPSTREAM,
  fork = FORK
} = {}) {
  assertWriteAllowed(fork);
  if (fork.toLowerCase() === upstream.toLowerCase()) {
    throw new Error(`Refusing to mirror ${upstream} into itself; the crew only writes to the fork.`);
  }
  if (apply && !token) {
    throw new Error('apply requires a token: set GITHUB_TOKEN before mirroring issues.');
  }

  const upstreamIssues = await listIssues({ fetchFn, token, repoSlug: upstream, labels: 'bug', state: 'open' });
  const candidates = upstreamIssues.filter((issue) => issue && !issue.pull_request);

  const forkIssues = await listIssues({ fetchFn, token, repoSlug: fork, labels: MIRROR_LABEL, state: 'all' });
  const mirroredUrls = new Set();
  for (const forkIssue of forkIssues) {
    for (const url of markersIn(forkIssue && forkIssue.body)) mirroredUrls.add(url);
  }

  const created = [];
  for (const issue of candidates) {
    if (mirroredUrls.has(issue.html_url)) continue;

    if (!apply) {
      log(`[dry-run] would mirror #${issue.number} ${issue.title}`);
      created.push(issue.number);
      continue;
    }

    assertWriteAllowed(fork);
    await requestJson({
      fetchFn,
      token,
      method: 'POST',
      url: `${API}/repos/${fork}/issues`,
      payload: {
        title: issue.title,
        body: buildMirrorBody(issue),
        labels: ['bug', MIRROR_LABEL]
      }
    });
    created.push(issue.number);
  }

  return {
    upstreamCount: candidates.length,
    alreadyMirrored: mirroredUrls.size,
    created,
    dryRun: !apply
  };
}

function usage() {
  return [
    'Usage: node scripts/mirror-issues.mjs [--apply]',
    '',
    `Mirrors open bug issues from ${UPSTREAM} into ${FORK}, skipping ones already mirrored.`,
    'Dry run by default (no writes, no token needed).',
    '--apply creates the missing mirror issues in the fork and requires GITHUB_TOKEN.'
  ].join('\n');
}

async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    return;
  }
  const unknown = argv.filter((arg) => arg !== '--apply');
  if (unknown.length > 0) throw new Error(`Unknown argument(s): ${unknown.join(', ')}`);

  const apply = argv.includes('--apply');
  const result = await mirrorIssues({ apply, token: process.env.GITHUB_TOKEN });

  console.log(`upstream bug issues: ${result.upstreamCount}`);
  console.log(`already mirrored: ${result.alreadyMirrored}`);
  const verb = result.dryRun ? 'would create' : 'created';
  const numbers = result.created.length > 0 ? ` (#${result.created.join(', #')})` : '';
  console.log(`${verb}: ${result.created.length}${numbers}`);
  if (result.dryRun) console.log('dry run only; re-run with --apply to create the missing mirrors');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`mirror-issues: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
