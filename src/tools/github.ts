import { Octokit } from '@octokit/rest';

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

export interface GithubClientLike {
  rest: {
    issues: {
      listForRepo: (params: Record<string, unknown>) => Promise<{ data: unknown }>;
      create: (params: Record<string, unknown>) => Promise<{ data: unknown }>;
    };
    pulls: {
      list: (params: Record<string, unknown>) => Promise<{ data: unknown }>;
      create: (params: Record<string, unknown>) => Promise<{ data: unknown }>;
    };
  };
}

type LabelLike = string | { name?: unknown };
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

export interface OctokitRequestOptions {
  request?: { headers: { authorization: string } };
}

/**
 * Builds the Octokit constructor options for the fork client.
 *
 * Credential proxies that swap tokens often only rewrite an explicit
 * `Authorization: Bearer <token>` header, so a present token becomes a Bearer
 * request header instead of Octokit's `auth` option (which would emit
 * `authorization: token <token>`). Without a token no auth or headers are set.
 */
export function buildOctokitOptions(token?: string | null): OctokitRequestOptions {
  const value = token?.trim();
  if (!value) return {};
  return { request: { headers: { authorization: `Bearer ${value}` } } };
}

export class GithubFork {
  readonly owner: string;
  readonly repo: string;
  private readonly client: GithubClientLike;

  constructor(options: { forkRepo: string; client?: GithubClientLike; token?: string }) {
    const parsed = parseRepoSlug(options.forkRepo);
    this.owner = parsed.owner;
    this.repo = parsed.repo;
    this.client =
      options.client ??
      new Octokit(buildOctokitOptions(options.token)) as unknown as GithubClientLike;
  }

  assertAllowed(owner: string, repo: string): void {
    const requested = `${owner}/${repo}`;
    const configured = `${this.owner}/${this.repo}`;
    if (owner.toLowerCase() !== this.owner.toLowerCase() || repo.toLowerCase() !== this.repo.toLowerCase()) {
      throw new ForkGuardError(`Refusing to access ${requested}; configured fork is ${configured}`);
    }
  }

  async listBugIssues(label?: string): Promise<BugIssue[]> {
    this.assertAllowed(this.owner, this.repo);
    const issues: BugIssue[] = [];
    const labels = label ?? 'bug';
    for (let page = 1; ; page += 1) {
      const response = await this.client.rest.issues.listForRepo({
        owner: this.owner,
        repo: this.repo,
        labels,
        state: 'open',
        per_page: 100,
        page
      });
      const items = Array.isArray(response.data) ? response.data : [];
      for (const item of items) {
        const issue = toIssue(item);
        if (issue) issues.push(issue);
      }
      if (page === 1 && items.length > 1) break;
      if (page > 1 || items.length < 100) break;
    }
    return issues;
  }

  async findOrCreateDraftPr(options: { branch: string; title: string; body: string; base?: string }): Promise<DraftPrResult> {
    this.assertAllowed(this.owner, this.repo);
    const existing = await this.client.rest.pulls.list({
      owner: this.owner,
      repo: this.repo,
      head: `${this.owner}:${options.branch}`,
      state: 'open'
    });
    const existingItems = Array.isArray(existing.data) ? existing.data : [];
    const firstExisting = toPull(existingItems[0]);
    if (firstExisting) return firstExisting;
    const created = await this.client.rest.pulls.create({
      owner: this.owner,
      repo: this.repo,
      head: options.branch,
      base: options.base ?? 'main',
      title: options.title,
      body: options.body,
      draft: true
    });
    const data = isRecord(created.data) ? created.data : {};
    return {
      number: asNumber(data.number),
      url: asString(data.html_url),
      created: true
    };
  }

  async createReportIssue(options: { title: string; body: string }): Promise<{ number: number; url: string }> {
    this.assertAllowed(this.owner, this.repo);
    const created = await this.client.rest.issues.create({
      owner: this.owner,
      repo: this.repo,
      title: options.title,
      body: options.body
    });
    const data = isRecord(created.data) ? created.data : {};
    return { number: asNumber(data.number), url: asString(data.html_url) };
  }
}
