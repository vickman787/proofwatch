import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseDashboardArgs, runCli, waitForDashboardShutdown } from '../src/cli.js';
import { newLedger, saveLedger, transition, withOutputs } from '../src/ledger/ledger.js';
import { startDashboard } from '../src/web/server.js';

async function tempSetup() {
  const dir = await mkdtemp(join(tmpdir(), 'proofwatch-cli-'));
  const ledgerDir = join(dir, 'ledger');
  const configPath = join(dir, 'proofwatch.config.json');
  await writeFile(
    configPath,
    JSON.stringify({ forkRepo: 'owner/repo', sonarProjectKey: 'key', ledgerDir, spendCapUsd: 12 }, null, 2),
    'utf8'
  );
  return { dir, ledgerDir, configPath };
}

function makeIo() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      out: (line: string) => out.push(line),
      err: (line: string) => err.push(line)
    },
    out,
    err
  };
}

describe('runCli', () => {
  it('shows help', async () => {
    const sink = makeIo();
    const code = await runCli(['--help'], sink.io);
    expect(code).toBe(0);
    expect(sink.out.join('\n')).toContain('proofwatch shift start [--dry-run] [--max-issues <n>] [--issue <n>]');
  });

  it('documents --recheck-minutes in usage', async () => {
    const sink = makeIo();
    const code = await runCli(['--help'], sink.io);
    expect(code).toBe(0);
    expect(sink.out.join('\n')).toContain('[--recheck-minutes <n>]');
    expect(sink.out.join('\n')).toContain('after queue empties, re-run ready branch suites every n minutes until report time');
  });

  it('rejects unknown commands', async () => {
    const sink = makeIo();
    const code = await runCli(['bogus'], sink.io);
    expect(code).toBe(2);
    expect(sink.err[0]).toContain('unknown command: bogus');
  });

  it('prints status for two ledgers', async () => {
    const { configPath, ledgerDir } = await tempSetup();
    const ready = await saveLedger(ledgerDir, transition(transition(newLedger(1, 'one'), 'triaged'), 'repro_writing'));
    const inFlight = await saveLedger(ledgerDir, transition(newLedger(2, 'two'), 'triaged'));
    void ready;
    void inFlight;

    const sink = makeIo();
    const code = await runCli(['shift', 'status'], sink.io, configPath);
    expect(code).toBe(0);
    expect(sink.out.join('\n')).toContain('fork repo: owner/repo');
    expect(sink.out.join('\n')).toContain('spend cap USD: 12');
    expect(sink.out.join('\n')).toContain('issue count: 2');
    expect(sink.out.join('\n')).toContain('repro_writing: 1');
    expect(sink.out.join('\n')).toContain('triaged: 1');
  });

  it('prints status and resume output for terminal and in-flight ledgers', async () => {
    const { configPath, ledgerDir } = await tempSetup();
    await saveLedger(ledgerDir, transition(transition(transition(transition(transition(transition(transition(newLedger(3, 'done'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'), 'fix_verified_green'), 'gate_pending'), 'gate_passed'));
    await saveLedger(ledgerDir, transition(newLedger(4, 'need work'), 'triaged'));

    const statusSink = makeIo();
    expect(await runCli(['shift', 'status'], statusSink.io, configPath)).toBe(0);
    expect(statusSink.out.join('\n')).toContain('gate_passed: 1');

    const resumeSink = makeIo();
    expect(await runCli(['shift', 'resume'], resumeSink.io, configPath)).toBe(0);
    expect(resumeSink.out.join('\n')).toContain('resume #3 at gate_passed (checkpoint 7)');
    expect(resumeSink.out.join('\n')).toContain('resume #4 at triaged (checkpoint 1)');
  });

  it('reports missing config path', async () => {
    const sink = makeIo();
    const missing = join(tmpdir(), `missing-${Date.now()}.json`);
    const code = await runCli(['shift', 'status'], sink.io, missing);
    expect(code).toBe(1);
    expect(sink.err[0]).toContain(missing);
  });

  it('prints resume plan', async () => {
    const { configPath, ledgerDir } = await tempSetup();
    const prReady = transition(transition(transition(transition(transition(transition(transition(newLedger(3, 'done'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'), 'fix_verified_green'), 'gate_pending'), 'gate_passed');
    const inFlight = transition(transition(newLedger(4, 'going'), 'triaged'), 'repro_writing');
    await saveLedger(ledgerDir, transition(prReady, 'pr_ready', undefined, new Date('2026-12-19T02:14:22.000Z')));
    await saveLedger(ledgerDir, inFlight);

    const sink = makeIo();
    const code = await runCli(['shift', 'resume'], sink.io, configPath);
    expect(code).toBe(0);
    expect(sink.out.join('\n')).toContain('skip #3 · already done (pr_ready)');
    expect(sink.out.join('\n')).toContain('resume #4 at repro_writing (checkpoint 2)');
  });

  it('prints a morning report from config-ledger-log dirs', async () => {
    const { configPath, ledgerDir, dir } = await tempSetup();
    const logDir = join(dir, 'logs');
    await mkdir(logDir, { recursive: true });
    await saveLedger(
      ledgerDir,
      withOutputs(
        transition(transition(transition(transition(transition(transition(transition(newLedger(1, 'Ship it | now'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'), 'fix_verified_green'), 'gate_pending'), 'gate_passed'),
        {
          failingOutput: 'fail',
          gateStatus: 'pass',
          prUrl: 'https://example.test/pr/1',
          prNumber: 88,
          testPath: 'tests/ship.test.ts',
          filesChanged: 2,
          insertions: 9,
          deletions: 1
        }
      )
    );
    await saveLedger(ledgerDir, transition(newLedger(2, 'Waiting'), 'triaged'));
    await writeFile(join(logDir, 'run-2026-12-19.jsonl'), JSON.stringify({ ts: '2026-12-19T05:00:00.000Z', actor: 'proofwatch', event: 'morning report', detail: {} }) + '\n', 'utf8');
    await writeFile(join(logDir, 'run-2026-12-18.jsonl'), JSON.stringify({ ts: '2026-12-18T05:00:00.000Z', actor: 'proofwatch', event: 'older', detail: {} }) + '\n', 'utf8');
    await writeFile(configPath, JSON.stringify({ forkRepo: 'owner/repo', sonarProjectKey: 'key', ledgerDir, logDir, spendCapUsd: 12 }, null, 2), 'utf8');

    const sink = makeIo();
    const code = await runCli(['shift', 'report'], sink.io, configPath);
    expect(code).toBe(0);
    const output = sink.out.join('\n');
    expect(output).toContain('# Morning Report');
    expect(output).toContain('2 bugs still in progress');
    expect(output).toContain('Ship it \\| now');
    expect(output).toContain('None.');
    expect(output).toContain('05:00:00 proofwatch · morning report');
    expect(output).not.toContain('emoji');
  });

  it('forwards --dry-run and --max-issues so the pipeline never runs', async () => {
    const { configPath } = await tempSetup();
    const issue = {
      number: 1,
      title: 'bug one',
      body: 'This bug reproduces with a detailed explanation and steps to reproduce.',
      labels: ['bug'],
      url: 'https://example.test/issues/1',
      createdAt: '2026-12-19T00:00:00.000Z',
      comments: 1
    };
    const github = { listBugIssues: vi.fn().mockResolvedValue([issue, { ...issue, number: 2, title: 'bug two' }]), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn() };
    const processIssue = vi.fn();
    const runDurably = vi.fn(async (stages: any) => { await stages.scout(); await stages.processQueue(); await stages.gateSummary(); return stages.report(); });

    const sink = makeIo();
    const code = await runCli(['shift', 'start', '--dry-run', '--max-issues', '1'], sink.io, configPath, {
      env: { GITHUB_TOKEN: 'x', SONAR_TOKEN: 'y', OPENAI_API_KEY: 'z' },
      startDeps: { github, processIssue: processIssue as never, runDurably }
    });

    expect(code).toBe(0);
    expect(processIssue).not.toHaveBeenCalled();
    expect(github.createReportIssue).not.toHaveBeenCalled();
    expect(github.findOrCreateDraftPr).not.toHaveBeenCalled();
    expect(runDurably).not.toHaveBeenCalled();
    const output = sink.out.join('\n');
    expect(output).toContain('ranked 1');
    expect(output).toContain('#1 score');
    expect(output).not.toContain('#2 score');
  });

  it('runs plug test', async () => {
    const sink = makeIo();
    const code = await runCli(['shift', 'plug-test'], sink.io);
    expect(code).toBe(0);
    expect(sink.out.join('\n')).toContain('PLUG TEST PASS');
  }, 30000);
});

describe('parseDashboardArgs', () => {
  it('defaults to 127.0.0.1:4173', () => {
    expect(parseDashboardArgs([])).toEqual({ port: 4173, host: '127.0.0.1' });
  });

  it('parses --port and --host in any order', () => {
    expect(parseDashboardArgs(['--port', '8080'])).toEqual({ port: 8080, host: '127.0.0.1' });
    expect(parseDashboardArgs(['--host', '0.0.0.0'])).toEqual({ port: 4173, host: '0.0.0.0' });
    expect(parseDashboardArgs(['--host', '0.0.0.0', '--port', '0'])).toEqual({ port: 0, host: '0.0.0.0' });
  });

  it('rejects invalid ports', () => {
    for (const value of ['65536', '-1', 'abc', '4173.5', '12x']) {
      expect(() => parseDashboardArgs(['--port', value])).toThrow(/Invalid value for --port/);
    }
  });

  it('rejects missing values and unknown flags', () => {
    expect(() => parseDashboardArgs(['--port'])).toThrow('Missing value for --port');
    expect(() => parseDashboardArgs(['--host'])).toThrow('Missing value for --host');
    expect(() => parseDashboardArgs(['--host', '   '])).toThrow('Missing value for --host');
    expect(() => parseDashboardArgs(['--verbose'])).toThrow('Unknown flag: --verbose');
  });
});

describe('shift dashboard', () => {
  async function dashboardSetup() {
    const { configPath, ledgerDir, dir } = await tempSetup();
    const logDir = join(dir, 'logs');
    await mkdir(logDir, { recursive: true });
    await writeFile(configPath, JSON.stringify({ forkRepo: 'owner/repo', sonarProjectKey: 'key', ledgerDir, logDir, spendCapUsd: 12 }, null, 2), 'utf8');
    await saveLedger(
      ledgerDir,
      withOutputs(transition(transition(newLedger(7, 'Dashboard seeded bug'), 'triaged'), 'needs_human'), { questionDraft: 'which build?' })
    );
    await saveLedger(ledgerDir, transition(newLedger(8, 'Still in flight'), 'triaged'));
    return { configPath, ledgerDir, logDir };
  }

  async function printedUrl(out: string[]): Promise<string> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const line = out.find((entry) => entry.startsWith('Proofwatch dashboard: '));
      if (line) return line.slice('Proofwatch dashboard: '.length);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('dashboard URL was not printed');
  }

  it('serves the seeded ledger on an ephemeral port and stops on SIGINT', async () => {
    const { configPath } = await dashboardSetup();
    const signals = new EventEmitter();
    const sink = makeIo();
    const pending = runCli(['shift', 'dashboard', '--port', '0'], sink.io, configPath, { env: {}, dashboardDeps: { signals } });

    try {
      const url = await printedUrl(sink.out);
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(url).not.toMatch(/:0$/);

      const home = await fetch(`${url}/`);
      expect(home.status).toBe(200);
      expect(home.headers.get('content-type')).toContain('text/html');
      const html = await home.text();
      expect(html).toContain('Morning Report');
      expect(html).toContain('Dashboard seeded bug');
      expect(html).not.toContain('Demo data');

      const api = await fetch(`${url}/api/report`);
      expect(api.status).toBe(200);
      expect(api.headers.get('content-type')).toContain('application/json');
      expect(await api.json()).toMatchObject({ totals: { examined: 2, needsHuman: 1, inProgress: 1 } });

      const plug = await fetch(`${url}/plug-test`, { method: 'POST' });
      expect(plug.status).toBe(404);
    } finally {
      signals.emit('SIGINT');
    }

    await expect(pending).resolves.toBe(0);
  });

  it('returns 2 for bad dashboard arguments', async () => {
    const { configPath } = await dashboardSetup();
    const sink = makeIo();
    expect(await runCli(['shift', 'dashboard', '--port', 'nope'], sink.io, configPath, { env: {} })).toBe(2);
    expect(sink.err[0]).toContain('Invalid value for --port: nope');

    const unknown = makeIo();
    expect(await runCli(['shift', 'dashboard', '--watch'], unknown.io, configPath, { env: {} })).toBe(2);
    expect(unknown.err[0]).toContain('Unknown flag: --watch');
  });

  it('returns 1 when the requested port is already bound', async () => {
    const { configPath } = await dashboardSetup();
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const address = blocker.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      const sink = makeIo();
      expect(await runCli(['shift', 'dashboard', '--port', String(port)], sink.io, configPath, { env: {} })).toBe(1);
      expect(sink.err[0]).toContain('EADDRINUSE');
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });
});

describe('waitForDashboardShutdown', () => {
  const missingDir = (name: string): string => join(tmpdir(), `proofwatch-missing-${name}`);

  it('resolves once the server closes on its own', async () => {
    const { server } = await startDashboard({ ledgerDir: missingDir('ledger'), logDir: missingDir('logs'), port: 0 });
    const waiting = waitForDashboardShutdown(server, new EventEmitter());
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await expect(waiting).resolves.toBeUndefined();
  });

  it('closes the server on SIGTERM and detaches its listeners', async () => {
    const signals = new EventEmitter();
    const { server } = await startDashboard({ ledgerDir: missingDir('ledger'), logDir: missingDir('logs'), port: 0 });
    const waiting = waitForDashboardShutdown(server, signals);
    signals.emit('SIGTERM');
    await expect(waiting).resolves.toBeUndefined();
    expect(server.listening).toBe(false);
    expect(signals.listenerCount('SIGINT')).toBe(0);
    expect(signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('stays settled when a second signal arrives before close completes', async () => {
    const signals = new EventEmitter();
    const { server } = await startDashboard({ ledgerDir: missingDir('ledger'), logDir: missingDir('logs'), port: 0 });
    const waiting = waitForDashboardShutdown(server, signals);
    signals.emit('SIGINT');
    signals.emit('SIGTERM');
    await expect(waiting).resolves.toBeUndefined();
    expect(server.listening).toBe(false);
  });

  it('resolves immediately for an already closed server', async () => {
    const { server } = await startDashboard({ ledgerDir: missingDir('ledger'), logDir: missingDir('logs'), port: 0 });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await expect(waitForDashboardShutdown(server, new EventEmitter())).resolves.toBeUndefined();
  });
});
