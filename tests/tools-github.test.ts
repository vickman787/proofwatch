import { describe, expect, it } from 'vitest';
import { GithubFork, ForkGuardError, parseRepoSlug, type FetchFn } from '../src/tools/github.js';

type RecordedCall = { url: string; method: string; headers: Record<string, string>; body?: string };

type Reply = { status?: number; body?: unknown; rawBody?: string };

function makeFetch(handler: (call: RecordedCall) => Reply | Reply[]): { fetchFn: FetchFn; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    const call: RecordedCall = { url, method: init.method, headers: init.headers, body: init.body };
    calls.push(call);
    const configured = handler(call);
    const reply = Array.isArray(configured) ? configured.shift() : configured;
    if (!reply) throw new Error(`No response configured for ${init.method} ${url}`);
    const status = reply.status ?? 200;
    const text = reply.rawBody ?? (reply.body === undefined ? '' : JSON.stringify(reply.body));
    return { ok: status >= 200 && status < 300, status, text: async () => text };
  };
  return { fetchFn, calls };
}

function issueItem(number: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number,
    title: `Bug ${number}`,
    body: null,
    labels: ['bug'],
    html_url: `u${number}`,
    created_at: `t${number}`,
    comments: 0,
    ...overrides
  };
}

function url(call: RecordedCall): URL {
  return new URL(call.url);
}

describe('parseRepoSlug', () => {
  it('parses owner and repo', () => {
    expect(parseRepoSlug('Acme/Proofwatch')).toEqual({ owner: 'Acme', repo: 'Proofwatch' });
    expect(parseRepoSlug('  Acme/proofwatch.js  ')).toEqual({ owner: 'Acme', repo: 'proofwatch.js' });
  });

  it('rejects malformed slugs', () => {
    expect(() => parseRepoSlug('oops')).toThrow(ForkGuardError);
    expect(() => parseRepoSlug('owner/ repo')).toThrow(ForkGuardError);
    expect(() => parseRepoSlug('a/b/c')).toThrow(ForkGuardError);
  });
});

describe('GithubFork fork guard', () => {
  it('exposes the configured owner and repo and guards case-insensitively', () => {
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch' });
    expect(fork.owner).toBe('Acme');
    expect(fork.repo).toBe('Proofwatch');
    expect(() => fork.assertAllowed('acme', 'proofwatch')).not.toThrow();
    expect(() => fork.assertAllowed('upstream', 'proofwatch')).toThrow(ForkGuardError);
    expect(() => fork.assertAllowed('upstream', 'proofwatch')).toThrow(/upstream.*Acme\/Proofwatch/i);
  });

  it('refuses a mismatched repo and always targets the configured fork', async () => {
    const { fetchFn, calls } = makeFetch(() => ({ body: [] }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn });
    expect(() => fork.assertAllowed('Acme', 'other')).toThrow(ForkGuardError);
    expect(() => fork.assertAllowed('Acme', 'other')).toThrow(/Acme\/other.*Acme\/Proofwatch/);
    await fork.listBugIssues();
    expect(calls).toHaveLength(1);
    expect(url(calls[0]).pathname).toBe('/repos/Acme/Proofwatch/issues');
  });
});

describe('GithubFork requests', () => {
  it('sends the bearer header and API headers when a token is present', async () => {
    const { fetchFn, calls } = makeFetch(() => ({ body: [issueItem(1)] }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token: 'ghp_secret', fetchFn });
    await fork.listBugIssues();
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].headers).toMatchObject({
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      authorization: 'Bearer ghp_secret'
    });
    expect(calls[0].body).toBeUndefined();
    expect(new URL(calls[0].url).origin).toBe('https://api.github.com');
  });

  it('omits authorization entirely when no token is configured', async () => {
    for (const token of [undefined, '', '   ']) {
      const { fetchFn, calls } = makeFetch(() => ({ body: [issueItem(1)] }));
      const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token, fetchFn });
      await fork.listBugIssues();
      expect(calls[0].headers).not.toHaveProperty('authorization');
      expect(Object.keys(calls[0].headers).map((key) => key.toLowerCase())).not.toContain('authorization');
    }
  });
});

describe('GithubFork.listBugIssues', () => {
  it('pages until a short page and maps issues while dropping pull requests', async () => {
    const firstPage = [
      issueItem(1, { labels: ['bug', { name: 'p1' }], comments: 2 }),
      issueItem(2, { title: 'PR', html_url: 'u2', pull_request: {} }),
      ...Array.from({ length: 98 }, (_, index) => issueItem(index + 3))
    ];
    const { fetchFn, calls } = makeFetch((call) =>
      url(call).searchParams.get('page') === '1' ? { body: firstPage } : { body: [issueItem(101, { body: 'body', labels: [{ name: 'triage' }], comments: 5 })] }
    );
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token: 'ghp_secret', fetchFn });

    const issues = await fork.listBugIssues('bug');

    expect(issues).toHaveLength(100);
    expect(issues[0]).toEqual({ number: 1, title: 'Bug 1', body: '', labels: ['bug', 'p1'], url: 'u1', createdAt: 't1', comments: 2 });
    expect(issues.map((issue) => issue.number)).not.toContain(2);
    expect(issues.at(-1)).toEqual({ number: 101, title: 'Bug 101', body: 'body', labels: ['triage'], url: 'u101', createdAt: 't101', comments: 5 });

    expect(calls).toHaveLength(2);
    const first = url(calls[0]);
    expect(first.pathname).toBe('/repos/Acme/Proofwatch/issues');
    expect(first.searchParams.get('labels')).toBe('bug');
    expect(first.searchParams.get('state')).toBe('open');
    expect(first.searchParams.get('per_page')).toBe('100');
    expect(first.searchParams.get('page')).toBe('1');
    expect(url(calls[1]).searchParams.get('page')).toBe('2');
    expect(calls[1].url).toContain('labels=bug');
  });

  it('defaults to the bug label and stops after a single short page', async () => {
    const { fetchFn, calls } = makeFetch(() => ({ body: [issueItem(5, { body: 'b' })] }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn });

    const issues = await fork.listBugIssues();

    expect(issues).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(url(calls[0]).searchParams.get('labels')).toBe('bug');
  });

  it('returns an empty list for a non-array payload and passes custom labels through', async () => {
    const { fetchFn, calls } = makeFetch(() => ({ body: { message: 'unexpected' } }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn });

    await expect(fork.listBugIssues('needs triage')).resolves.toEqual([]);
    expect(url(calls[0]).searchParams.get('labels')).toBe('needs triage');
  });
});

describe('GithubFork.findOrCreateDraftPr', () => {
  it('returns an existing open pull request without posting', async () => {
    const { fetchFn, calls } = makeFetch(() => ({ body: [{ number: 7, html_url: 'pr7' }] }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token: 'ghp_secret', fetchFn });

    await expect(fork.findOrCreateDraftPr({ branch: 'feat', title: 'T', body: 'B' })).resolves.toEqual({ number: 7, url: 'pr7', created: false });

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('GET');
    const existing = url(calls[0]);
    expect(existing.pathname).toBe('/repos/Acme/Proofwatch/pulls');
    expect(existing.searchParams.get('head')).toBe('Acme:feat');
    expect(existing.searchParams.get('state')).toBe('open');
  });

  it('creates a draft pull request when none exists', async () => {
    const { fetchFn, calls } = makeFetch((call) =>
      call.method === 'GET' ? { body: [] } : { body: { number: 9, html_url: 'pr9' } }
    );
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token: 'ghp_secret', fetchFn });

    await expect(fork.findOrCreateDraftPr({ branch: 'feature/fix', title: 'T', body: 'B', base: 'develop' })).resolves.toEqual({
      number: 9,
      url: 'pr9',
      created: true
    });

    expect(calls.map((call) => call.method)).toEqual(['GET', 'POST']);
    expect(calls[0].url).toContain('head=Acme%3Afeature%2Ffix');
    const created = url(calls[1]);
    expect(created.pathname).toBe('/repos/Acme/Proofwatch/pulls');
    expect(calls[1].headers['content-type']).toBe('application/json');
    expect(calls[1].headers.authorization).toBe('Bearer ghp_secret');
    expect(JSON.parse(calls[1].body ?? '{}')).toEqual({
      head: 'feature/fix',
      base: 'develop',
      title: 'T',
      body: 'B',
      draft: true
    });
  });

  it('defaults the base branch to main and ignores unusable existing entries', async () => {
    const { fetchFn, calls } = makeFetch((call) =>
      call.method === 'GET' ? { body: [{ number: 7 }, { number: 8, html_url: '' }] } : { body: { number: 10, html_url: 'pr10' } }
    );
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn });

    await expect(fork.findOrCreateDraftPr({ branch: 'feat', title: 'T', body: 'B' })).resolves.toEqual({
      number: 10,
      url: 'pr10',
      created: true
    });
    expect(JSON.parse(calls[1].body ?? '{}')).toMatchObject({ base: 'main', draft: true });
    expect(calls[1].headers).not.toHaveProperty('authorization');
  });
});

describe('GithubFork.createReportIssue', () => {
  it('posts the report to the fork issues endpoint', async () => {
    const { fetchFn, calls } = makeFetch(() => ({ body: { number: 11, html_url: 'issue11' } }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token: 'ghp_secret', fetchFn });

    await expect(fork.createReportIssue({ title: 'Report', body: 'Body' })).resolves.toEqual({ number: 11, url: 'issue11' });

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('POST');
    expect(url(calls[0]).pathname).toBe('/repos/Acme/Proofwatch/issues');
    expect(calls[0].headers['content-type']).toBe('application/json');
    expect(JSON.parse(calls[0].body ?? '{}')).toEqual({ title: 'Report', body: 'Body' });
  });

  it('falls back to zero when the response lacks a number', async () => {
    const { fetchFn } = makeFetch(() => ({ body: { html_url: 'issue-only' } }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn });

    await expect(fork.createReportIssue({ title: 'Report', body: 'Body' })).resolves.toEqual({ number: 0, url: 'issue-only' });
  });
});

describe('GithubFork error handling', () => {
  it('reports the HTTP status and the GitHub message without leaking the token', async () => {
    const { fetchFn } = makeFetch(() => ({ status: 401, body: { message: 'Bad credentials' } }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token: 'ghp_secret_token', fetchFn });

    let message = '';
    try {
      await fork.listBugIssues();
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('401');
    expect(message).toContain('Bad credentials');
    expect(message).toContain('GET /repos/Acme/Proofwatch/issues');
    expect(message).not.toContain('ghp_secret_token');
  });

  it('handles non-JSON error bodies defensively', async () => {
    const { fetchFn } = makeFetch(() => ({ status: 502, rawBody: '<html>bad gateway</html>' }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token: 'ghp_secret_token', fetchFn });

    await expect(fork.createReportIssue({ title: 'T', body: 'B' })).rejects.toThrow(/HTTP 502/);
  });

  it('wraps transport failures with method and path but not the token', async () => {
    const fetchFn: FetchFn = async () => {
      throw new Error('network down ghp_secret_token');
    };
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token: 'ghp_secret_token', fetchFn });

    let message = '';
    try {
      await fork.createReportIssue({ title: 'T', body: 'B' });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('POST /repos/Acme/Proofwatch/issues');
    expect(message).toContain('network down');
    expect(message).not.toContain('ghp_secret_token');
  });
});
