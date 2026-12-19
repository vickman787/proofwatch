import { describe, expect, it } from 'vitest';
import { GithubFork, ForkGuardError, parseRepoSlug, buildOctokitOptions, type GithubClientLike } from '../src/tools/github.js';

type Call = { method: string; params: Record<string, unknown> };

function makeClient(responses: Record<string, unknown[]>): { client: GithubClientLike; calls: Call[] } {
  const calls: Call[] = [];
  const next = (method: string) => {
    const queue = responses[method] ?? [];
    const value = queue.shift();
    if (value === undefined) throw new Error(`No response configured for ${method}`);
    return value;
  };
  return {
    calls,
    client: {
      rest: {
        issues: {
          listForRepo: async (params) => {
            calls.push({ method: 'issues.listForRepo', params });
            return { data: next('issues.listForRepo') };
          },
          create: async (params) => {
            calls.push({ method: 'issues.create', params });
            return { data: next('issues.create') };
          }
        },
        pulls: {
          list: async (params) => {
            calls.push({ method: 'pulls.list', params });
            return { data: next('pulls.list') };
          },
          create: async (params) => {
            calls.push({ method: 'pulls.create', params });
            return { data: next('pulls.create') };
          }
        }
      }
    }
  };
}

describe('parseRepoSlug', () => {
  it('parses owner and repo', () => {
    expect(parseRepoSlug('Acme/Proofwatch')).toEqual({ owner: 'Acme', repo: 'Proofwatch' });
  });

  it('rejects malformed slugs', () => {
    expect(() => parseRepoSlug('oops')).toThrow(ForkGuardError);
    expect(() => parseRepoSlug('owner/ repo')).toThrow(ForkGuardError);
  });
});

describe('buildOctokitOptions', () => {
  it('uses an explicit bearer header and no auth option when a token is present', () => {
    const options = buildOctokitOptions('ghp_secrettoken');
    expect(options).toEqual({ request: { headers: { authorization: 'Bearer ghp_secrettoken' } } });
    expect(options).not.toHaveProperty('auth');
    expect(JSON.stringify(options)).not.toContain('"auth"');
  });

  it('sets no auth and no authorization header when no token is present', () => {
    for (const token of [undefined, null, '', '   ']) {
      const options = buildOctokitOptions(token);
      expect(options).toEqual({});
      expect(options.request?.headers.authorization).toBeUndefined();
    }
  });

  it('constructs the fork client with bearer options and leaves the fork guard unchanged', () => {
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token: 'ghp_secrettoken' });
    expect(fork.owner).toBe('Acme');
    expect(fork.repo).toBe('Proofwatch');
    expect(() => fork.assertAllowed('acme', 'proofwatch')).not.toThrow();
    expect(() => fork.assertAllowed('upstream', 'proofwatch')).toThrow(ForkGuardError);
    expect(() => new GithubFork({ forkRepo: 'Acme/Proofwatch' })).not.toThrow();
  });
});

describe('GithubFork', () => {
  it('guards fork access case-insensitively', () => {
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', client: makeClient({}).client });
    expect(() => fork.assertAllowed('acme', 'proofwatch')).not.toThrow();
    expect(() => fork.assertAllowed('upstream', 'proofwatch')).toThrow(/upstream.*Acme\/Proofwatch/i);
  });

  it('lists bug issues with pagination and mapping', async () => {
    const { client, calls } = makeClient({
      'issues.listForRepo': [
        [
          { number: 1, title: 'Bug 1', body: null, labels: ['bug', { name: 'p1' }], html_url: 'u1', created_at: 't1', comments: 2 },
          { number: 2, title: 'PR', body: 'x', labels: [{ name: 'bug' }], html_url: 'u2', created_at: 't2', comments: 0, pull_request: {} }
        ],
        [
          { number: 3, title: 'Bug 3', body: 'body', labels: [{ name: 'triage' }], html_url: 'u3', created_at: 't3', comments: 5 },
          { number: 4, title: 'Bug 4', body: 'body4', labels: [], html_url: 'u4', created_at: 't4', comments: 1 }
        ]
      ]
    });
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', client });
    const issues = await fork.listBugIssues('bug');
    expect(issues).toEqual([
      { number: 1, title: 'Bug 1', body: '', labels: ['bug', 'p1'], url: 'u1', createdAt: 't1', comments: 2 }
    ]);
    expect(calls.every((call) => call.params.owner === 'Acme' && call.params.repo === 'Proofwatch')).toBe(true);
  });

  it('lists issues without a label when omitted', async () => {
    const { client, calls } = makeClient({ 'issues.listForRepo': [[{ number: 5, title: 'Bug 5', body: 'b', labels: [], html_url: 'u5', created_at: 't5', comments: 1 }]] });
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', client });
    const issues = await fork.listBugIssues();
    expect(issues).toHaveLength(1);
    expect(calls[0].params).toMatchObject({ owner: 'Acme', repo: 'Proofwatch', labels: 'bug', state: 'open' });
  });

  it('finds existing draft prs without creating', async () => {
    const { client, calls } = makeClient({ 'pulls.list': [[{ number: 7, html_url: 'pr7' }]] });
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', client });
    await expect(fork.findOrCreateDraftPr({ branch: 'feat', title: 'T', body: 'B' })).resolves.toEqual({ number: 7, url: 'pr7', created: false });
    expect(calls).toHaveLength(1);
  });

  it('creates a draft pr when none exists', async () => {
    const { client, calls } = makeClient({
      'pulls.list': [[]],
      'pulls.create': [{ number: 9, html_url: 'pr9' }]
    });
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', client });
    await expect(fork.findOrCreateDraftPr({ branch: 'feat', title: 'T', body: 'B', base: 'develop' })).resolves.toEqual({ number: 9, url: 'pr9', created: true });
    expect(calls[0]).toEqual({ method: 'pulls.list', params: { owner: 'Acme', repo: 'Proofwatch', head: 'Acme:feat', state: 'open' } });
    expect(calls[1]).toEqual({ method: 'pulls.create', params: { owner: 'Acme', repo: 'Proofwatch', head: 'feat', base: 'develop', title: 'T', body: 'B', draft: true } });
  });

  it('creates report issues only on the fork', async () => {
    const { client, calls } = makeClient({ 'issues.create': [{ number: 11, html_url: 'issue11' }] });
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', client });
    await expect(fork.createReportIssue({ title: 'Report', body: 'Body' })).resolves.toEqual({ number: 11, url: 'issue11' });
    expect(calls).toEqual([{ method: 'issues.create', params: { owner: 'Acme', repo: 'Proofwatch', title: 'Report', body: 'Body' } }]);
  });

  it('returns fallback values when API data is partial', async () => {
    const { client } = makeClient({ 'pulls.list': [[{ number: 7, html_url: 'pr-only' }]], 'issues.create': [{ html_url: 'issue-only' }] });
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', client });
    await expect(fork.findOrCreateDraftPr({ branch: 'feat', title: 'T', body: 'B' })).resolves.toEqual({ number: 7, url: 'pr-only', created: false });
    await expect(fork.createReportIssue({ title: 'Report', body: 'Body' })).resolves.toEqual({ number: 0, url: 'issue-only' });
  });

  it('creates an empty-head draft pr when none exists and preserves explicit labels in issue creation', async () => {
    const { client, calls } = makeClient({ 'pulls.list': [[]], 'pulls.create': [{ number: 12, html_url: 'pr12' }], 'issues.create': [{ number: 13, html_url: 'issue13' }] });
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', client });
    await expect(fork.findOrCreateDraftPr({ branch: 'feat', title: 'T', body: 'B' })).resolves.toEqual({ number: 12, url: 'pr12', created: true });
    await expect(fork.createReportIssue({ title: 'Report', body: 'Body' })).resolves.toEqual({ number: 13, url: 'issue13' });
    expect(calls[0].params).toMatchObject({ head: 'Acme:feat', state: 'open' });
  });
});
