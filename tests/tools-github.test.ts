import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GithubFork, ForkGuardError, parseRepoSlug, type FetchFn, type GitExec } from '../src/tools/github.js';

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
    expect(calls.map((call) => `${call.method} ${url(call).pathname}`)).toEqual([
      'GET /repos/Acme/Proofwatch/pulls',
      'POST /repos/Acme/Proofwatch/pulls'
    ]);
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

  it('resolves the base from the fork default branch and ignores unusable existing entries', async () => {
    const { fetchFn, calls } = makeFetch((call) => {
      if (call.method === 'POST') return { body: { number: 10, html_url: 'pr10' } };
      if (url(call).pathname === '/repos/Acme/Proofwatch') return { body: { default_branch: 'master' } };
      return { body: [{ number: 7 }, { number: 8, html_url: '' }] };
    });
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn });

    await expect(fork.findOrCreateDraftPr({ branch: 'feat', title: 'T', body: 'B' })).resolves.toEqual({
      number: 10,
      url: 'pr10',
      created: true
    });
    expect(calls.map((call) => `${call.method} ${url(call).pathname}`)).toEqual([
      'GET /repos/Acme/Proofwatch/pulls',
      'GET /repos/Acme/Proofwatch',
      'POST /repos/Acme/Proofwatch/pulls'
    ]);
    expect(JSON.parse(calls[2].body ?? '{}')).toMatchObject({ base: 'master', draft: true });
    expect(calls[2].headers).not.toHaveProperty('authorization');
  });

  it('caches the resolved default branch across calls on the same instance', async () => {
    const { fetchFn, calls } = makeFetch((call) => {
      if (call.method === 'POST') return { body: { number: 12, html_url: 'pr12' } };
      if (url(call).pathname === '/repos/Acme/Proofwatch') return { body: { default_branch: 'master' } };
      return { body: [] };
    });
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token: 'ghp_secret', fetchFn });

    await fork.findOrCreateDraftPr({ branch: 'feat', title: 'T', body: 'B' });
    await fork.findOrCreateDraftPr({ branch: 'feat-two', title: 'T', body: 'B' });

    expect(calls.filter((call) => url(call).pathname === '/repos/Acme/Proofwatch')).toHaveLength(1);
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts.map((call) => JSON.parse(call.body ?? '{}').base)).toEqual(['master', 'master']);
    expect(posts[0]?.headers.authorization).toBe('Bearer ghp_secret');
  });

  it('fails clearly and never falls back to main when the repo has no usable default_branch', async () => {
    const { fetchFn, calls } = makeFetch((call) => {
      if (call.method === 'POST') return { body: { number: 13, html_url: 'pr13' } };
      if (url(call).pathname === '/repos/Acme/Proofwatch') return { body: { default_branch: '   ' } };
      return { body: [] };
    });
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn });

    await expect(fork.findOrCreateDraftPr({ branch: 'feat', title: 'T', body: 'B' })).rejects.toThrow(
      /GET \/repos\/Acme\/Proofwatch returned no usable default_branch for Acme\/Proofwatch/
    );
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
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

  it('appends GitHub errors[] details and still redacts the token', async () => {
    const { fetchFn } = makeFetch(() => ({
      status: 422,
      body: {
        message: 'Validation Failed',
        errors: [
          { resource: 'PullRequest', code: 'custom', field: 'base', message: "base branch 'main' not found (ghp_secret_token)" },
          { resource: 'PullRequest', field: 'head' },
          'a plain string entry'
        ]
      }
    }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token: 'ghp_secret_token', fetchFn });

    let message = '';
    try {
      await fork.createReportIssue({ title: 'T', body: 'B' });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('HTTP 422');
    expect(message).toContain('Validation Failed');
    expect(message).toContain("base branch 'main' not found");
    expect(message).toContain('PullRequest.base custom');
    expect(message).toContain('PullRequest.head');
    expect(message).toContain('a plain string entry');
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

describe('GithubFork.pushWorktreeBranch', () => {
  const worktrees: string[] = [];

  afterEach(async () => {
    await Promise.all(worktrees.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  const diffText = ['M\tsrc/mod.py', 'A\tnew.txt', 'A\tscript.sh', 'D\tgone.txt', 'R100\told.txt\trenamed.txt'].join('\n');

  async function fixture(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'proofwatch-gh-push-'));
    worktrees.push(dir);
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/mod.py'), 'fixed\n');
    await writeFile(join(dir, 'new.txt'), 'hello\n');
    await writeFile(join(dir, 'script.sh'), '#!/bin/sh\n');
    await chmod(join(dir, 'script.sh'), 0o755);
    await writeFile(join(dir, 'renamed.txt'), 'renamed\n');
    return dir;
  }

  function makeExec(handler: (args: string[], cwd: string) => { stdout?: string; stderr?: string; exitCode?: number }) {
    const calls: string[][] = [];
    const exec: GitExec = async (args, cwd) => {
      calls.push(args);
      const reply = handler(args, cwd);
      return { stdout: reply.stdout ?? '', stderr: reply.stderr ?? '', exitCode: reply.exitCode ?? 0 };
    };
    return { exec, calls };
  }

  function gitExec(options: { master?: boolean; main?: boolean; head?: string; diff?: string; diffExitCode?: number; diffStderr?: string; message?: string } = {}) {
    return makeExec((args) => {
      if (args[0] === 'merge-base') {
        const ref = args[2];
        if (ref === 'origin/master') return options.master ? { stdout: 'master-base-sha\n' } : { exitCode: 1, stderr: 'fatal: Not a valid object name origin/master' };
        if (ref === 'origin/main') return options.main ? { stdout: 'main-base-sha\n' } : { exitCode: 1, stderr: 'fatal: Not a valid object name origin/main' };
      }
      if (args.includes('diff')) return { stdout: options.diff ?? diffText, stderr: options.diffStderr ?? '', exitCode: options.diffExitCode ?? 0 };
      if (args[0] === 'rev-parse') return options.head ? { stdout: `${options.head}\n` } : { exitCode: 1, stderr: 'fatal: ambiguous argument HEAD~1' };
      if (args[0] === 'log') return { stdout: options.message ?? 'proofwatch: fix #7 title\n' };
      return { exitCode: 1, stderr: `unexpected git ${args.join(' ')}` };
    });
  }

  function pushHandler(overrides: { master?: Reply; main?: Reply; commit?: Reply; blobs?: Reply; trees?: Reply; newCommit?: Reply; refs?: Reply; existingRef?: Reply; patch?: Reply } = {}) {
    let blobs = 0;
    return (call: RecordedCall): Reply => {
      const path = url(call).pathname;
      if (call.method === 'GET' && path.endsWith('/git/ref/heads/master')) return overrides.master ?? { status: 404, body: { message: 'Not Found' } };
      if (call.method === 'GET' && path.endsWith('/git/ref/heads/main')) return overrides.main ?? { body: { object: { sha: 'base-sha' } } };
      if (call.method === 'GET' && path.includes('/git/ref/heads/')) return overrides.existingRef ?? { body: { object: { sha: 'old-sha' } } };
      if (call.method === 'GET' && path.includes('/git/commits/')) return overrides.commit ?? { body: { tree: { sha: 'base-tree' } } };
      if (call.method === 'POST' && path.endsWith('/git/blobs')) {
        blobs += 1;
        return overrides.blobs ?? { body: { sha: `blob-${blobs}` } };
      }
      if (call.method === 'POST' && path.endsWith('/git/trees')) return overrides.trees ?? { body: { sha: 'new-tree' } };
      if (call.method === 'POST' && path.endsWith('/git/commits')) return overrides.newCommit ?? { body: { sha: 'new-commit' } };
      if (call.method === 'POST' && path.endsWith('/git/refs')) return overrides.refs ?? { status: 201, body: { ref: 'refs/heads/x' } };
      if (call.method === 'PATCH' && path.includes('/git/refs/heads/')) return overrides.patch ?? { body: { ref: 'refs/heads/x' } };
      throw new Error(`unexpected ${call.method} ${path}`);
    };
  }

  it('rebuilds the branch as blobs, a tree, a commit and a ref over the REST API', async () => {
    const dir = await fixture();
    const { fetchFn, calls } = makeFetch(pushHandler());
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', token: 'ghp_secret', fetchFn, exec: gitExec({ main: true }).exec });

    const result = await fork.pushWorktreeBranch(dir, 'proofwatch/issue-7');

    expect(result).toEqual({ branch: 'proofwatch/issue-7', sha: 'new-commit' });
    expect(calls.map((call) => `${call.method} ${url(call).pathname.slice('/repos/Acme/Proofwatch'.length)}`)).toEqual([
      'GET /git/ref/heads/master',
      'GET /git/ref/heads/main',
      'GET /git/commits/base-sha',
      'POST /git/blobs',
      'POST /git/blobs',
      'POST /git/blobs',
      'POST /git/blobs',
      'POST /git/trees',
      'POST /git/commits',
      'POST /git/refs'
    ]);

    const blobs = calls.filter((call) => url(call).pathname.endsWith('/git/blobs'));
    expect(blobs.map((call) => Buffer.from(JSON.parse(call.body ?? '{}').content, 'base64').toString('utf8'))).toEqual(['fixed\n', 'hello\n', '#!/bin/sh\n', 'renamed\n']);
    for (const call of blobs) {
      expect(JSON.parse(call.body ?? '{}').encoding).toBe('base64');
      expect(call.headers.authorization).toBe('Bearer ghp_secret');
    }

    const tree = calls.find((call) => call.method === 'POST' && url(call).pathname.endsWith('/git/trees'));
    expect(JSON.parse(tree?.body ?? '{}')).toEqual({
      base_tree: 'base-tree',
      tree: [
        { path: 'src/mod.py', mode: '100644', type: 'blob', sha: 'blob-1' },
        { path: 'new.txt', mode: '100644', type: 'blob', sha: 'blob-2' },
        { path: 'script.sh', mode: '100755', type: 'blob', sha: 'blob-3' },
        { path: 'gone.txt', mode: '100644', type: 'blob', sha: null },
        { path: 'old.txt', mode: '100644', type: 'blob', sha: null },
        { path: 'renamed.txt', mode: '100644', type: 'blob', sha: 'blob-4' }
      ]
    });

    const commit = calls.find((call) => call.method === 'POST' && url(call).pathname.endsWith('/git/commits'));
    expect(JSON.parse(commit?.body ?? '{}')).toEqual({
      message: 'proofwatch: fix #7 title',
      author: { name: 'Proofwatch', email: 'proofwatch@verdiktlabs.site' },
      committer: { name: 'Proofwatch', email: 'proofwatch@verdiktlabs.site' },
      tree: 'new-tree',
      parents: ['base-sha']
    });

    const ref = calls.find((call) => call.method === 'POST' && url(call).pathname.endsWith('/git/refs'));
    expect(JSON.parse(ref?.body ?? '{}')).toEqual({ ref: 'refs/heads/proofwatch/issue-7', sha: 'new-commit' });
  });

  it('uses master when the fork has one and never falls back to main', async () => {
    const dir = await fixture();
    const { exec, calls: gitCalls } = gitExec({ master: true });
    const { fetchFn, calls } = makeFetch(pushHandler({ master: { body: { object: { sha: 'master-base-sha' } } } }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn, exec });

    await expect(fork.pushWorktreeBranch(dir, 'proofwatch/issue-8')).resolves.toEqual({ branch: 'proofwatch/issue-8', sha: 'new-commit' });

    expect(calls.some((call) => url(call).pathname.endsWith('/git/ref/heads/main'))).toBe(false);
    expect(calls[1].url).toContain('/git/commits/master-base-sha');
    expect(gitCalls.filter((args) => args[0] === 'merge-base').map((args) => args[2])).toEqual(['origin/master']);
    expect(calls.filter((call) => call.method === 'GET')).toHaveLength(2);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(7);
  });

  it('falls back to HEAD~1 when neither origin/master nor origin/main resolves locally', async () => {
    const dir = await fixture();
    const { exec, calls: gitCalls } = gitExec({ head: 'parent-sha' });
    const { fetchFn, calls } = makeFetch(pushHandler());
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn, exec });

    await fork.pushWorktreeBranch(dir, 'proofwatch/issue-9');

    expect(gitCalls.find((args) => args.includes('diff'))?.at(-1)).toBe('parent-sha');
    expect(JSON.parse(calls.find((call) => call.method === 'POST' && url(call).pathname.endsWith('/git/commits'))?.body ?? '{}').parents).toEqual(['base-sha']);
  });

  it('carries binary content through base64 without mangling it', async () => {
    const bytes = Buffer.from([0, 255, 1, 254, 10, 0]);
    const dir = await fixture();
    await writeFile(join(dir, 'blob.bin'), bytes);
    const { fetchFn, calls } = makeFetch(pushHandler());
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn, exec: gitExec({ main: true, diff: 'M\tblob.bin' }).exec });

    await fork.pushWorktreeBranch(dir, 'proofwatch/issue-10');

    const blob = calls.find((call) => url(call).pathname.endsWith('/git/blobs'));
    expect(Buffer.from(JSON.parse(blob?.body ?? '{}').content, 'base64')).toEqual(bytes);
  });

  it('treats an existing ref at the same commit as done', async () => {
    const dir = await fixture();
    const { fetchFn, calls } = makeFetch(pushHandler({
      refs: { status: 422, body: { message: 'Reference already exists' } },
      existingRef: { body: { object: { sha: 'new-commit' } } }
    }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn, exec: gitExec({ main: true }).exec });

    await expect(fork.pushWorktreeBranch(dir, 'proofwatch/issue-11')).resolves.toEqual({ branch: 'proofwatch/issue-11', sha: 'new-commit' });

    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
    expect(url(calls.at(-1)!).pathname).toBe('/repos/Acme/Proofwatch/git/ref/heads/proofwatch/issue-11');
  });

  it('force-updates a proofwatch branch that already points elsewhere', async () => {
    const dir = await fixture();
    const { fetchFn, calls } = makeFetch(pushHandler({
      refs: { status: 422, body: { message: 'Reference already exists' } },
      existingRef: { body: { object: { sha: 'old-commit' } } }
    }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn, exec: gitExec({ main: true }).exec });

    await expect(fork.pushWorktreeBranch(dir, 'proofwatch/issue-12')).resolves.toEqual({ branch: 'proofwatch/issue-12', sha: 'new-commit' });

    const patch = calls.find((call) => call.method === 'PATCH');
    expect(url(patch!).pathname).toBe('/repos/Acme/Proofwatch/git/refs/heads/proofwatch/issue-12');
    expect(JSON.parse(patch?.body ?? '{}')).toEqual({ sha: 'new-commit', force: true });
  });

  it('refuses to force-update a branch that is not a proofwatch branch', async () => {
    const dir = await fixture();
    const { fetchFn, calls } = makeFetch(pushHandler({
      refs: { status: 422, body: { message: 'Reference already exists' } },
      existingRef: { body: { object: { sha: 'old-commit' } } }
    }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn, exec: gitExec({ main: true }).exec });

    await expect(fork.pushWorktreeBranch(dir, 'feature/fix')).rejects.toThrow(/Refusing to force-update feature\/fix/);
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('refuses to push when the worktree has no changes', async () => {
    const dir = await fixture();
    const { fetchFn, calls } = makeFetch(pushHandler());
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn, exec: gitExec({ main: true, diff: '' }).exec });

    await expect(fork.pushWorktreeBranch(dir, 'proofwatch/issue-13')).rejects.toThrow(/No changes to push for proofwatch\/issue-13/);
    expect(calls).toHaveLength(0);
  });

  it('reports a local git diff failure without leaking the token', async () => {
    const dir = await fixture();
    const { fetchFn } = makeFetch(pushHandler());
    const fork = new GithubFork({
      forkRepo: 'Acme/Proofwatch',
      token: 'ghp_secret',
      fetchFn,
      exec: gitExec({ main: true, diffExitCode: 1, diffStderr: 'fatal: ghp_secret denied' }).exec
    });

    const error = await fork.pushWorktreeBranch(dir, 'proofwatch/issue-14').catch((thrown: Error) => thrown);
    expect((error as Error).message).toMatch(/git diff failed/);
    expect((error as Error).message).not.toContain('ghp_secret');
  });

  it('rejects responses that omit the blob, tree, or commit sha', async () => {
    const dir = await fixture();
    const cases: Array<{ overrides: Parameters<typeof pushHandler>[0]; pattern: RegExp }> = [
      { overrides: { blobs: { body: {} } }, pattern: /no blob sha/ },
      { overrides: { trees: { body: {} } }, pattern: /no tree sha/ },
      { overrides: { newCommit: { body: {} } }, pattern: /no commit sha/ }
    ];
    for (const { overrides, pattern } of cases) {
      const { fetchFn } = makeFetch(pushHandler(overrides));
      const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn, exec: gitExec({ main: true }).exec });
      await expect(fork.pushWorktreeBranch(dir, 'proofwatch/issue-15')).rejects.toThrow(pattern);
    }
  });

  it('reports a missing default branch ref', async () => {
    const dir = await fixture();
    const notFound = { status: 404, body: { message: 'Not Found' } };
    const { fetchFn, calls } = makeFetch(pushHandler({ master: notFound, main: notFound }));
    const fork = new GithubFork({ forkRepo: 'Acme/Proofwatch', fetchFn, exec: gitExec({ main: true }).exec });

    await expect(fork.pushWorktreeBranch(dir, 'proofwatch/issue-16')).rejects.toThrow(/GET \/repos\/Acme\/Proofwatch\/git\/ref\/heads\/main failed with HTTP 404/);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });
});
