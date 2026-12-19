import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/cli.js';
import { newLedger, saveLedger, transition, withOutputs } from '../src/ledger/ledger.js';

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
