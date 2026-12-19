import { describe, expect, it } from 'vitest';

// @ts-expect-error -- plain Node ESM script with no TypeScript declarations
import { assertWriteAllowed, FORK, mirrorIssues, mirrorMarker, UPSTREAM } from '../scripts/mirror-issues.mjs';

type FetchCall = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
};

type UpstreamIssue = {
  number: number;
  title: string;
  html_url: string;
  body?: string | null;
  pull_request?: { url: string };
};

const API = 'https://api.github.com';
const UPSTREAM_PATH = `${API}/repos/${UPSTREAM}/issues`;
const FORK_PATH = `${API}/repos/${FORK}/issues`;

function upstreamUrl(number: number): string {
  return `https://github.com/${UPSTREAM}/issues/${number}`;
}

function upstreamIssue(number: number, title: string, body: string | null = `Steps to reproduce #${number}`): UpstreamIssue {
  return { number, title, html_url: upstreamUrl(number), body };
}

function upstreamPullRequest(number: number): UpstreamIssue {
  return {
    number,
    title: 'chore: bump deps',
    html_url: `https://github.com/${UPSTREAM}/pull/${number}`,
    body: null,
    pull_request: { url: `${API}/repos/${UPSTREAM}/pulls/${number}` }
  };
}

function existingMirror(number: number, upstreamNumber: number): UpstreamIssue {
  const url = upstreamUrl(upstreamNumber);
  return {
    number,
    title: `Mirror of #${upstreamNumber}`,
    html_url: `https://github.com/${FORK}/issues/${number}`,
    body: `Mirrored from ${url} for the Proofwatch night shift.\n\n${mirrorMarker(url)}`
  };
}

function jsonResponse(data: unknown) {
  return { ok: true, status: 200, json: async () => data };
}

function makeFetcher(config: { upstream?: unknown[]; fork?: unknown[] }) {
  const calls: FetchCall[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({
      url: href,
      method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : undefined
    });

    if (method === 'POST') {
      if (href !== FORK_PATH) throw new Error(`unexpected POST ${href}`);
      return jsonResponse({ number: 900 + calls.length, html_url: `https://github.com/${FORK}/issues/900` });
    }
    if (href.startsWith(`${UPSTREAM_PATH}?`)) return jsonResponse(config.upstream ?? []);
    if (href.startsWith(`${FORK_PATH}?`)) return jsonResponse(config.fork ?? []);
    throw new Error(`unexpected GET ${href}`);
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

function posts(calls: FetchCall[]): FetchCall[] {
  return calls.filter((call) => call.method === 'POST');
}

function header(call: FetchCall, name: string): string | undefined {
  const key = Object.keys(call.headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : call.headers[key];
}

describe('mirrorIssues', () => {
  it('dry run lists only the unmirrored upstream bug issues and posts nothing', async () => {
    const { fetchFn, calls } = makeFetcher({
      upstream: [upstreamIssue(11, 'crash on parse'), upstreamPullRequest(12), upstreamIssue(13, 'wrong tz')],
      fork: [existingMirror(101, 11)]
    });
    const lines: string[] = [];

    const result = await mirrorIssues({ fetchFn, log: (line: string) => lines.push(line) });

    expect(result).toEqual({ upstreamCount: 2, alreadyMirrored: 1, created: [13], dryRun: true });
    expect(posts(calls)).toHaveLength(0);
    expect(lines).toEqual(['[dry-run] would mirror #13 wrong tz']);
  });

  it('apply posts only to the fork with the marker, labels and bearer token', async () => {
    const { fetchFn, calls } = makeFetcher({
      upstream: [upstreamIssue(11, 'crash on parse'), upstreamIssue(13, 'wrong tz', null)],
      fork: [existingMirror(101, 11)]
    });

    const result = await mirrorIssues({ fetchFn, token: 'test-token', apply: true, log: () => {} });

    expect(result).toEqual({ upstreamCount: 2, alreadyMirrored: 1, created: [13], dryRun: false });
    const created = posts(calls);
    expect(created).toHaveLength(1);
    expect(created[0].url).toBe(FORK_PATH);
    expect(header(created[0], 'authorization')).toBe('Bearer test-token');

    const payload = JSON.parse(created[0].body as string) as { title: string; body: string; labels: string[] };
    expect(payload.title).toBe('wrong tz');
    expect(payload.labels).toEqual(['bug', 'proofwatch-mirror']);
    expect(payload.body.split('\n')[0]).toBe(
      `Mirrored from ${upstreamUrl(13)} for the Proofwatch night shift. Fixes land as draft PRs on this fork only; nothing is posted upstream.`
    );
    expect(payload.body).toContain('_No description provided._');
    expect(payload.body).toContain(mirrorMarker(upstreamUrl(13)));
    expect(payload.body.trimEnd().endsWith(mirrorMarker(upstreamUrl(13)))).toBe(true);
  });

  it('is idempotent once both upstream issues are mirrored', async () => {
    const { fetchFn, calls } = makeFetcher({
      upstream: [upstreamIssue(11, 'crash on parse'), upstreamIssue(13, 'wrong tz')],
      fork: [existingMirror(101, 11), existingMirror(102, 13)]
    });

    const result = await mirrorIssues({ fetchFn, token: 'test-token', apply: true, log: () => {} });

    expect(result).toEqual({ upstreamCount: 2, alreadyMirrored: 2, created: [], dryRun: false });
    expect(posts(calls)).toHaveLength(0);
  });

  it('refuses to write anywhere but the fork', async () => {
    const neverFetch = (async () => {
      throw new Error('fetch should not be called');
    }) as unknown as typeof fetch;

    expect(() => assertWriteAllowed(UPSTREAM)).toThrow(/refus/i);
    expect(() => assertWriteAllowed('vickman787/arrow')).not.toThrow();
    expect(() => assertWriteAllowed(FORK.toUpperCase())).not.toThrow();

    await expect(mirrorIssues({ fork: UPSTREAM, apply: true, token: 'x', fetchFn: neverFetch })).rejects.toThrow(/refus/i);
  });

  it('apply without a token fails naming GITHUB_TOKEN before any write', async () => {
    const { fetchFn, calls } = makeFetcher({ upstream: [upstreamIssue(11, 'crash on parse')] });

    await expect(mirrorIssues({ fetchFn, apply: true })).rejects.toThrow(/GITHUB_TOKEN/);
    expect(posts(calls)).toHaveLength(0);
  });
});
