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

  constructor(options: { forkRepo: string; token?: string; fetchFn?: FetchFn }) {
    const parsed = parseRepoSlug(options.forkRepo);
    this.owner = parsed.owner;
    this.repo = parsed.repo;
    const token = options.token?.trim();
    this.token = token ? token : undefined;
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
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

  private async request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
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
    const data = parseJsonBody(text);
    if (response.status < 200 || response.status >= 300) {
      const detail = isRecord(data) && typeof data.message === 'string' ? `: ${data.message}` : '';
      throw new Error(`GitHub ${method} ${path} failed with HTTP ${response.status}${redact(detail, this.token)}`);
    }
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

    const created = await this.request('POST', this.repoPath('/pulls'), {
      head: options.branch,
      base: options.base ?? 'main',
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
}
