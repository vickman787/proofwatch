import { execa } from 'execa';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PROOFWATCH_GIT_EMAIL, PROOFWATCH_GIT_NAME, scrubSecrets } from './git.js';

export class ForkGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForkGuardError';
  }
}

export function parseRepoSlug(slug: string): { owner: string; repo: string } {
  const match = /^([^/]+)\/([^/]+)$/.exec(slug.trim());
  if (!match) throw new ForkGuardError(`Malformed repo slug: ${slug}`);
  const [, owner, repo] = match;
  if (!owner || !repo || owner !== owner.trim() || repo !== repo.trim()) {
    throw new ForkGuardError(`Malformed repo slug: ${slug}`);
  }
  return { owner, repo };
}

export interface BugIssue {
  number: number;
  title: string;
  body: string;
  labels: string[];
  url: string;
  createdAt: string;
  comments: number;
}

export interface DraftPrResult {
  number: number;
  url: string;
  created: boolean;
}

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

/**
 * The subset of the global `fetch` signature this client uses: a string URL
 * plus a plain init object. Kept minimal so tests can inject a stub.
 */
export type FetchFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string }
) => Promise<FetchResponseLike>;

export interface GitCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * The subset of `execa` this client uses for local git: an argument list plus a working
 * directory. Kept minimal so tests can inject a stub instead of spawning git.
 */
export type GitExec = (args: string[], cwd: string) => Promise<GitCommandResult>;

async function execGit(args: string[], cwd: string): Promise<GitCommandResult> {
  const result = await execa('git', args, { cwd, reject: false });
  return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', exitCode: result.exitCode ?? 0 };
}

type IssueLike = {
  number?: unknown;
  title?: unknown;
  body?: unknown;
  labels?: unknown;
  html_url?: unknown;
  created_at?: unknown;
  comments?: unknown;
  pull_request?: unknown;
};
type PullLike = { number?: unknown; html_url?: unknown };

const API_BASE = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const PAGE_SIZE = 100;
const PROOFWATCH_IDENTITY = { name: PROOFWATCH_GIT_NAME, email: PROOFWATCH_GIT_EMAIL };
const PROOFWATCH_BRANCH_PREFIX = 'proofwatch/';

type TreeMode = '100644' | '100755';

interface TreeEntry {
  path: string;
  mode: TreeMode;
  type: 'blob';
  sha: string | null;
}

interface FileChange {
  status: string;
  path: string;
  from?: string;
}

/** A blob mode from the executable bits on disk, so a pushed script stays executable. */
async function blobMode(path: string): Promise<TreeMode> {
  const info = await stat(path);
  return (info.mode & 0o111) !== 0 ? '100755' : '100644';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function toLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item): string | null => {
      if (typeof item === 'string') return item;
      if (isRecord(item) && typeof item.name === 'string') return item.name;
      return null;
    })
    .filter((label): label is string => Boolean(label));
}

function toIssue(item: unknown): BugIssue | null {
  if (!isRecord(item)) return null;
  const issue = item as IssueLike;
  if (issue.pull_request !== undefined) return null;
  return {
    number: asNumber(issue.number),
    title: asString(issue.title),
    body: asString(issue.body),
    labels: toLabels(issue.labels),
    url: asString(issue.html_url),
    createdAt: asString(issue.created_at),
    comments: asNumber(issue.comments)
  };
}

function toPull(item: unknown): DraftPrResult | null {
  if (!isRecord(item)) return null;
  const pull = item as PullLike;
  const number = asNumber(pull.number, -1);
  const url = asString(pull.html_url);
  return number >= 0 && url ? { number, url, created: false } : null;
}

function parseJsonBody(text: string): unknown {
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function redact(text: string, secret: string | undefined): string {
  if (!secret) return text;
  return text.split(secret).join('[redacted]');
}

/**
 * Flattens GitHub's `errors[]` array into readable fragments, keeping whatever
 * of message, code, resource or field each entry actually carries.
 */
function errorDetails(data: unknown): string[] {
  if (!isRecord(data) || !Array.isArray(data.errors)) return [];
  const details: string[] = [];
  for (const entry of data.errors) {
    if (typeof entry === 'string') {
      const text = entry.trim();
      if (text) details.push(text);
      continue;
    }
    if (!isRecord(entry)) continue;
    const message = asString(entry.message).trim();
    const code = asString(entry.code).trim();
    const resource = asString(entry.resource).trim();
    const field = asString(entry.field).trim();
    const location = [resource, field].filter(Boolean).join('.');
    const detail = [message, location, code].filter(Boolean).join(' ');
    if (detail) details.push(detail);
  }
  return details;
}

/**
 * Thin GitHub REST client for the fork.
 *
 * Uses the global `fetch` rather than Octokit: credential proxies only swap an
 * explicit `Authorization: Bearer <token>` header, and Octokit's request path
 * does not produce one.
 */
export class GithubFork {
  readonly owner: string;
  readonly repo: string;
  private readonly token: string | undefined;
  private readonly fetchFn: FetchFn;
  private readonly exec: GitExec;
  private resolvedDefaultBranch: string | undefined;

  constructor(options: { forkRepo: string; token?: string; fetchFn?: FetchFn; exec?: GitExec }) {
    const parsed = parseRepoSlug(options.forkRepo);
    this.owner = parsed.owner;
    this.repo = parsed.repo;
    const token = options.token?.trim();
    this.token = token ? token : undefined;
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
    this.exec = options.exec ?? execGit;
  }

  assertAllowed(owner: string, repo: string): void {
    const requested = `${owner}/${repo}`;
    const configured = `${this.owner}/${this.repo}`;
    if (owner.toLowerCase() !== this.owner.toLowerCase() || repo.toLowerCase() !== this.repo.toLowerCase()) {
      throw new ForkGuardError(`Refusing to access ${requested}; configured fork is ${configured}`);
    }
  }

  private repoPath(suffix: string): string {
    return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}${suffix}`;
  }

  private async requestPath(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<{ status: number; data: unknown }> {
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': API_VERSION
    };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    let payload: string | undefined;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }

    let response: FetchResponseLike;
    try {
      response = await this.fetchFn(`${API_BASE}${path}`, { method, headers, body: payload });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`GitHub ${method} ${path} failed: ${redact(message, this.token)}`);
    }

    const text = await response.text();
    return { status: response.status, data: parseJsonBody(text) };
  }

  private httpError(method: string, path: string, status: number, data: unknown): Error {
    const detail = isRecord(data) && typeof data.message === 'string' ? `: ${data.message}` : '';
    const errors = errorDetails(data);
    const appended = errors.length > 0 ? ` (${errors.join('; ')})` : '';
    return new Error(redact(`GitHub ${method} ${path} failed with HTTP ${status}${detail}${appended}`, this.token));
  }

  private async request(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<unknown> {
    const { status, data } = await this.requestPath(method, path, body);
    if (status < 200 || status >= 300) throw this.httpError(method, path, status, data);
    return data;
  }

  async listBugIssues(label?: string): Promise<BugIssue[]> {
    this.assertAllowed(this.owner, this.repo);
    const issues: BugIssue[] = [];
    const labels = label ?? 'bug';
    for (let page = 1; ; page += 1) {
      const query = new URLSearchParams({
        labels,
        state: 'open',
        per_page: String(PAGE_SIZE),
        page: String(page)
      });
      const data = await this.request('GET', this.repoPath(`/issues?${query.toString()}`));
      const items = Array.isArray(data) ? data : [];
      for (const item of items) {
        const issue = toIssue(item);
        if (issue) issues.push(issue);
      }
      if (items.length < PAGE_SIZE) break;
    }
    return issues;
  }

  async findOrCreateDraftPr(options: { branch: string; title: string; body: string; base?: string }): Promise<DraftPrResult> {
    this.assertAllowed(this.owner, this.repo);
    const query = new URLSearchParams({ head: `${this.owner}:${options.branch}`, state: 'open' });
    const existing = await this.request('GET', this.repoPath(`/pulls?${query.toString()}`));
    const existingItems = Array.isArray(existing) ? existing : [];
    const firstExisting = toPull(existingItems[0]);
    if (firstExisting) return firstExisting;

    const base = options.base ?? (await this.defaultBranch());
    const created = await this.request('POST', this.repoPath('/pulls'), {
      head: options.branch,
      base,
      title: options.title,
      body: options.body,
      draft: true
    });
    const data = isRecord(created) ? created : {};
    return {
      number: asNumber(data.number),
      url: asString(data.html_url),
      created: true
    };
  }

  async createReportIssue(options: { title: string; body: string }): Promise<{ number: number; url: string }> {
    this.assertAllowed(this.owner, this.repo);
    const created = await this.request('POST', this.repoPath('/issues'), {
      title: options.title,
      body: options.body
    });
    const data = isRecord(created) ? created : {};
    return { number: asNumber(data.number), url: asString(data.html_url) };
  }

  /**
   * Pushes the committed worktree as a branch through the GitHub Git Data API.
   *
   * A git https push cannot carry a vault-surrogate bearer token, so the branch is rebuilt over
   * the REST API instead: blobs for every changed file, a tree based on the fork's default
   * branch, a commit parented on that branch, then the ref.
   */
  async pushWorktreeBranch(worktreeDir: string, branch: string): Promise<{ branch: string; sha: string }> {
    this.assertAllowed(this.owner, this.repo);
    const changes = await this.localChanges(worktreeDir);
    if (changes.length === 0) throw new Error(`No changes to push for ${branch} in ${worktreeDir}`);

    const baseSha = await this.defaultBranchHead();
    const baseCommit = await this.request('GET', this.repoPath(`/git/commits/${encodeURIComponent(baseSha)}`));
    const baseTree = isRecord(baseCommit) && isRecord(baseCommit.tree) ? asString(baseCommit.tree.sha) : '';
    if (!baseTree) throw new Error(`GitHub GET /git/commits/${baseSha} returned no tree sha`);

    const entries: TreeEntry[] = [];
    for (const change of changes) {
      if (change.status === 'D') {
        entries.push({ path: change.path, mode: '100644', type: 'blob', sha: null });
        continue;
      }
      if (change.status === 'R' && change.from) {
        entries.push({ path: change.from, mode: '100644', type: 'blob', sha: null });
      }
      const content = await readFile(join(worktreeDir, change.path));
      const blob = await this.request('POST', this.repoPath('/git/blobs'), { content: content.toString('base64'), encoding: 'base64' });
      const sha = isRecord(blob) ? asString(blob.sha) : '';
      if (!sha) throw new Error(`GitHub POST /git/blobs returned no blob sha for ${change.path}`);
      entries.push({ path: change.path, mode: await blobMode(join(worktreeDir, change.path)), type: 'blob', sha });
    }

    const treeData = await this.request('POST', this.repoPath('/git/trees'), { base_tree: baseTree, tree: entries });
    const treeSha = isRecord(treeData) ? asString(treeData.sha) : '';
    if (!treeSha) throw new Error('GitHub POST /git/trees returned no tree sha');

    const commit = await this.request('POST', this.repoPath('/git/commits'), {
      message: await this.headCommitMessage(worktreeDir),
      author: PROOFWATCH_IDENTITY,
      committer: PROOFWATCH_IDENTITY,
      tree: treeSha,
      parents: [baseSha]
    });
    const sha = isRecord(commit) ? asString(commit.sha) : '';
    if (!sha) throw new Error('GitHub POST /git/commits returned no commit sha');

    await this.upsertBranchRef(branch, sha);
    return { branch, sha };
  }

  /**
   * The fork's default branch name, from `GET /repos/{owner}/{repo}`.
   *
   * The base of a pull request must match the fork, which may be master or main;
   * guessing one produces a 422. The resolved name is cached per instance so
   * repeated calls do not re-GET the repo.
   */
  private async defaultBranch(): Promise<string> {
    if (this.resolvedDefaultBranch) return this.resolvedDefaultBranch;
    const path = this.repoPath('');
    const data = await this.request('GET', path);
    const branch = isRecord(data) ? asString(data.default_branch).trim() : '';
    if (!branch) {
      throw new Error(`GitHub GET ${path} returned no usable default_branch for ${this.owner}/${this.repo}`);
    }
    this.resolvedDefaultBranch = branch;
    return branch;
  }

  /** The fork's default branch head: master, or main when the fork has no master. */
  private async defaultBranchHead(): Promise<string> {
    for (const name of ['master', 'main']) {
      const path = this.repoPath(`/git/ref/heads/${name}`);
      const { status, data } = await this.requestPath('GET', path);
      if (status === 404 && name === 'master') continue;
      if (status < 200 || status >= 300) throw this.httpError('GET', path, status, data);
      const sha = isRecord(data) && isRecord(data.object) ? asString(data.object.sha) : '';
      if (!sha) throw new Error(`GitHub GET ${path} returned no ref sha`);
      return sha;
    }
    throw new Error(`GitHub cannot resolve the default branch for ${this.owner}/${this.repo}`);
  }

  /** Creates the branch ref, or moves an existing proofwatch branch onto the new commit. */
  private async upsertBranchRef(branch: string, sha: string): Promise<void> {
    const path = this.repoPath('/git/refs');
    const { status, data } = await this.requestPath('POST', path, { ref: `refs/heads/${branch}`, sha });
    if (status >= 200 && status < 300) return;
    if (status !== 422) throw this.httpError('POST', path, status, data);

    const existing = await this.request('GET', this.repoPath(`/git/ref/heads/${branch}`));
    const existingSha = isRecord(existing) && isRecord(existing.object) ? asString(existing.object.sha) : '';
    if (existingSha === sha) return;
    if (!branch.startsWith(PROOFWATCH_BRANCH_PREFIX)) {
      throw new Error(`Refusing to force-update ${branch}: it already points at ${existingSha || 'another commit'} and is not a proofwatch branch`);
    }
    await this.request('PATCH', this.repoPath(`/git/refs/heads/${branch}`), { sha, force: true });
  }

  /** Changed files against the fork's base commit, read from the local worktree. */
  private async localChanges(worktreeDir: string): Promise<FileChange[]> {
    const base = await this.mergeBase(worktreeDir);
    const result = await this.exec(['-c', 'core.quotePath=false', 'diff', '--name-status', '-M', base], worktreeDir);
    if (result.exitCode !== 0) {
      throw new Error(`git diff failed in ${worktreeDir}: ${scrubSecrets(result.stderr || result.stdout, this.token)}`);
    }
    const changes: FileChange[] = [];
    for (const line of result.stdout.split(/\r?\n/).filter(Boolean)) {
      const [status, first, second] = line.split('\t');
      if (!status || !first) continue;
      const letter = status.charAt(0).toUpperCase();
      if (letter === 'R' || letter === 'C') {
        if (!second) continue;
        changes.push({ status: letter === 'R' ? 'R' : 'A', path: second.trim(), from: first.trim() });
        continue;
      }
      changes.push({ status: letter, path: first.trim() });
    }
    return changes;
  }

  /** The merge base with origin/master, then origin/main, then the previous commit. */
  private async mergeBase(worktreeDir: string): Promise<string> {
    for (const ref of ['origin/master', 'origin/main']) {
      const result = await this.exec(['merge-base', 'HEAD', ref], worktreeDir);
      const sha = result.stdout.trim();
      if (result.exitCode === 0 && sha) return sha;
    }
    const fallback = await this.exec(['rev-parse', 'HEAD~1'], worktreeDir);
    const sha = fallback.stdout.trim();
    if (fallback.exitCode !== 0 || !sha) {
      throw new Error(`cannot determine a base commit for ${worktreeDir}: neither origin/master, origin/main nor HEAD~1 resolves`);
    }
    return sha;
  }

  private async headCommitMessage(worktreeDir: string): Promise<string> {
    const result = await this.exec(['log', '-1', '--format=%B'], worktreeDir);
    if (result.exitCode !== 0) {
      throw new Error(`git log failed in ${worktreeDir}: ${scrubSecrets(result.stderr || result.stdout, this.token)}`);
    }
    return result.stdout.trim() || 'proofwatch: update branch';
  }
}
