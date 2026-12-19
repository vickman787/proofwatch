import { describe, expect, it } from 'vitest';
import { SonarClient, SonarHttpError, SonarTimeoutError, type FetchFn } from '../src/tools/sonar.js';

type FetchCall = { url: string; init: { headers: Record<string, string> } };

function makeFetch(responses: Array<{ ok: boolean; status: number; json: unknown }>): { fetchFn: FetchFn; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  return {
    calls,
    fetchFn: async (url, init) => {
      calls.push({ url, init });
      const response = responses.shift();
      if (!response) throw new Error('No fetch response configured');
      return { ok: response.ok, status: response.status, json: async () => response.json };
    }
  };
}

describe('SonarClient', () => {
  it('builds gate URLs and auth headers', async () => {
    const { fetchFn, calls } = makeFetch([{ ok: true, status: 200, json: { projectStatus: { status: 'OK', conditions: [] } } }]);
    const client = new SonarClient({ token: 'secret', baseUrl: 'https://sonarcloud.io/', fetchFn });

    await client.getGateStatus('acme:proofwatch', 42);

    expect(calls).toEqual([
      {
        url: 'https://sonarcloud.io/api/qualitygates/project_status?projectKey=acme%3Aproofwatch&pullRequest=42',
        init: { headers: { Accept: 'application/json', Authorization: 'Bearer secret' } }
      }
    ]);
  });

  it('omits auth headers when no token is configured', async () => {
    const { fetchFn, calls } = makeFetch([{ ok: true, status: 200, json: { projectStatus: { status: 'OK', conditions: [] } } }]);
    const client = new SonarClient({ fetchFn });

    await client.getGateStatus('acme:proofwatch', 1);

    expect(calls[0]?.init.headers).toEqual({ Accept: 'application/json' });
    expect(calls[0]?.init.headers.Authorization).toBeUndefined();
  });

  it('parses gate status and conditions', async () => {
    const { fetchFn } = makeFetch([
      {
        ok: true,
        status: 200,
        json: {
          projectStatus: {
            status: 'WARN',
            conditions: [
              { status: 'ERROR', metricKey: 'coverage', comparator: 'LT', errorThreshold: '80', actualValue: '75' },
              { status: 'OK', metricKey: 'bugs' }
            ]
          }
        }
      }
    ]);
    const client = new SonarClient({ fetchFn });

    await expect(client.getGateStatus('acme:proofwatch', 1)).resolves.toEqual({
      status: 'WARN',
      conditions: [
        { status: 'ERROR', metricKey: 'coverage', comparator: 'LT', errorThreshold: '80', actualValue: '75' },
        { status: 'OK', metricKey: 'bugs', comparator: undefined, errorThreshold: undefined, actualValue: undefined }
      ]
    });
  });

  it('defaults to NONE for empty payloads', async () => {
    const { fetchFn } = makeFetch([{ ok: true, status: 200, json: {} }]);
    const client = new SonarClient({ fetchFn });

    await expect(client.getGateStatus('acme:proofwatch', 1)).resolves.toEqual({ status: 'NONE', conditions: [] });
  });

  it('falls back to NONE when project status is not a record', async () => {
    const { fetchFn } = makeFetch([{ ok: true, status: 200, json: { projectStatus: null } }]);
    const client = new SonarClient({ fetchFn });

    await expect(client.getGateStatus('acme:proofwatch', 1)).resolves.toEqual({ status: 'NONE', conditions: [] });
  });

  it('returns NONE when the gate API 404s because analysis is pending', async () => {
    const { fetchFn } = makeFetch([{ ok: false, status: 404, json: {} }]);
    const client = new SonarClient({ token: 'secret', fetchFn });

    await expect(client.getGateStatus('acme:proofwatch', 5)).resolves.toEqual({ status: 'NONE', conditions: [] });
  });

  it('throws http errors without exposing the token', async () => {
    const { fetchFn } = makeFetch([{ ok: false, status: 403, json: {} }]);
    const client = new SonarClient({ token: 'topsecret', fetchFn });

    await expect(client.getGateStatus('acme:proofwatch', 1)).rejects.toMatchObject({
      name: 'SonarHttpError',
      status: 403,
      message: 'SonarQube HTTP error: 403'
    });
  });

  it('maps issues safely', async () => {
    const { fetchFn } = makeFetch([
      {
        ok: true,
        status: 200,
        json: {
          issues: [
            { key: 'k1', rule: 'r1', severity: 'MAJOR', message: 'msg', component: 'comp', line: 12 },
            { key: 2, rule: null, severity: undefined, message: 99, component: true }
          ]
        }
      }
    ]);
    const client = new SonarClient({ fetchFn });

    await expect(client.getIssues('acme:proofwatch', 7)).resolves.toEqual([
      { key: 'k1', rule: 'r1', severity: 'MAJOR', message: 'msg', component: 'comp', line: 12 },
      { key: '', rule: '', severity: '', message: '', component: '', line: undefined }
    ]);
  });

  it('returns no issues when the issues API 404s because analysis is pending', async () => {
    const { fetchFn } = makeFetch([{ ok: false, status: 404, json: {} }]);
    const client = new SonarClient({ token: 'secret', fetchFn });

    await expect(client.getIssues('acme:proofwatch', 5)).resolves.toEqual([]);
  });

  it('throws http errors from the issues API for non-404 statuses', async () => {
    const { fetchFn } = makeFetch([{ ok: false, status: 500, json: {} }]);
    const client = new SonarClient({ token: 'topsecret', fetchFn });

    await expect(client.getIssues('acme:proofwatch', 5)).rejects.toMatchObject({
      name: 'SonarHttpError',
      status: 500,
      message: 'SonarQube HTTP error: 500'
    });
  });

  it('polls through NONE until terminal status', async () => {
    const { fetchFn } = makeFetch([
      { ok: true, status: 200, json: { projectStatus: { status: 'NONE' } } },
      { ok: true, status: 200, json: { projectStatus: { status: 'NONE' } } },
      { ok: true, status: 200, json: { projectStatus: { status: 'ERROR' } } }
    ]);
    const sleeps: number[] = [];
    let now = 0;
    const client = new SonarClient({ fetchFn, sleepFn: async (ms) => { sleeps.push(ms); now += ms; }, nowFn: () => now });

    await expect(client.pollGate({ projectKey: 'acme:proofwatch', pullRequest: 3, intervalMs: 250, timeoutMs: 1000 })).resolves.toEqual({ status: 'ERROR', conditions: [] });
    expect(sleeps).toEqual([250, 250]);
  });

  it('keeps waiting while the gate API 404s, then returns OK once analysed', async () => {
    const { fetchFn, calls } = makeFetch([
      { ok: false, status: 404, json: {} },
      { ok: true, status: 200, json: { projectStatus: { status: 'OK', conditions: [] } } }
    ]);
    const sleeps: number[] = [];
    let now = 0;
    const client = new SonarClient({ fetchFn, sleepFn: async (ms) => { sleeps.push(ms); now += ms; }, nowFn: () => now });

    await expect(client.pollGate({ projectKey: 'acme:proofwatch', pullRequest: 9, intervalMs: 250, timeoutMs: 5000 })).resolves.toEqual({
      status: 'OK',
      conditions: []
    });
    expect(sleeps).toEqual([250]);
    expect(calls).toHaveLength(2);
  });

  it('returns immediately on OK', async () => {
    const { fetchFn } = makeFetch([{ ok: true, status: 200, json: { projectStatus: { status: 'OK' } } }]);
    const sleeps: number[] = [];
    const client = new SonarClient({ fetchFn, sleepFn: async (ms) => { sleeps.push(ms); }, nowFn: () => 0 });

    await expect(client.pollGate({ projectKey: 'acme:proofwatch', pullRequest: 3 })).resolves.toEqual({ status: 'OK', conditions: [] });
    expect(sleeps).toEqual([]);
  });

  it('times out with the last status', async () => {
    const { fetchFn } = makeFetch([{ ok: true, status: 200, json: { projectStatus: { status: 'NONE' } } }]);
    const client = new SonarClient({ fetchFn, sleepFn: async () => {}, nowFn: () => 1000 });

    await expect(client.pollGate({ projectKey: 'acme:proofwatch', pullRequest: 3, intervalMs: 50, timeoutMs: 0 })).rejects.toMatchObject({
      name: 'SonarTimeoutError',
      lastStatus: 'NONE'
    });
  });

  it('throws timeout when the clock has already exceeded the limit', async () => {
    const { fetchFn } = makeFetch([{ ok: true, status: 200, json: { projectStatus: { status: 'NONE' } } }]);
    const client = new SonarClient({ fetchFn, sleepFn: async () => {}, nowFn: () => 2 });

    await expect(client.pollGate({ projectKey: 'acme:proofwatch', pullRequest: 3, intervalMs: 50, timeoutMs: 0 })).rejects.toMatchObject({
      name: 'SonarTimeoutError',
      lastStatus: 'NONE'
    });
  });
});
