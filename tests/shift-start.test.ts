import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { execa } from 'execa';
import { runCli } from '../src/cli.js';
import { buildCrewDeps, parseStartArgs, runShiftStart } from '../src/shift/start.js';
import { diffStats } from '../src/tools/git.js';
import { newLedger, saveLedger, transition, withOutputs, type IssueLedger } from '../src/ledger/ledger.js';
import type { BugIssue } from '../src/tools/github.js';
import type { PipelineResult } from '../src/crew/types.js';

function bugIssue(overrides: Partial<BugIssue> & Pick<BugIssue, 'number' | 'title'>): BugIssue {
  return {
    number: overrides.number,
    title: overrides.title,
    body: overrides.body ?? 'This bug reproduces with a detailed explanation and steps to reproduce.```py\nprint("oops")\n```',
    labels: overrides.labels ?? ['bug'],
    url: overrides.url ?? `https://example.test/issues/${overrides.number}`,
    createdAt: overrides.createdAt ?? '2026-12-19T00:00:00.000Z',
    comments: overrides.comments ?? 1
  };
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

async function tempRoot() {
  const dir = await mkdtemp(join(tmpdir(), 'proofwatch-start-'));
  const configPath = join(dir, 'proofwatch.config.json');
  const ledgerDir = join(dir, 'ledger');
  const logDir = join(dir, 'logs');
  await writeFile(configPath, JSON.stringify({ forkRepo: 'owner/repo', sonarProjectKey: 'key', ledgerDir, logDir, spendCapUsd: 12, maxIssuesPerNight: 5 }, null, 2), 'utf8');
  return { dir, configPath, ledgerDir, logDir };
}

describe('parseStartArgs', () => {
  it('parses valid flags', () => {
    expect(parseStartArgs(['--dry-run', '--max-issues', '3', '--issue', '7'])).toEqual({ dryRun: true, maxIssues: 3, issue: 7 });
  });

  it('rejects invalid flags', () => {
    expect(() => parseStartArgs(['--max-issues'])).toThrow('Missing value for --max-issues');
    expect(() => parseStartArgs(['--issue', 'abc'])).toThrow('Invalid value for --issue: abc');
  });

  it('rejects unknown flags', () => {
    expect(() => parseStartArgs(['--bogus'])).toThrow('Unknown flag: --bogus');
  });

  it('parses --retry', () => {
    expect(parseStartArgs(['--retry'])).toEqual({ retry: true });
    expect(parseStartArgs(['--retry', '--issue', '4'])).toEqual({ retry: true, issue: 4 });
    expect(() => parseStartArgs(['--retry=1'])).toThrow('Unknown flag: --retry=1');
  });

  it('parses --recheck-minutes into an interval', () => {
    expect(parseStartArgs(['--recheck-minutes', '45'])).toEqual({ recheckIntervalMs: 45 * 60000 });
    expect(parseStartArgs(['--dry-run', '--recheck-minutes', '1'])).toEqual({ dryRun: true, recheckIntervalMs: 60000 });
  });

  it('rejects invalid recheck minutes', () => {
    expect(() => parseStartArgs(['--recheck-minutes'])).toThrow('Missing value for --recheck-minutes');
    expect(() => parseStartArgs(['--recheck-minutes', '0'])).toThrow('Invalid value for --recheck-minutes: 0');
    expect(() => parseStartArgs(['--recheck-minutes', '1.5'])).toThrow('Invalid value for --recheck-minutes: 1.5');
    expect(() => parseStartArgs(['--recheck-minutes', 'soon'])).toThrow('Invalid value for --recheck-minutes: soon');
  });
});

describe('runShiftStart', () => {
  it('reports missing token names without secrets', async () => {
    const { dir } = await tempRoot();
    const config = JSON.parse(await readFile(join(dir, 'proofwatch.config.json'), 'utf8'));
    const error = await runShiftStart({ config, env: { GITHUB_TOKEN: '', OPENAI_API_KEY: '' }, rootDir: dir }).catch((thrown: Error) => thrown);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Missing required environment variable(s): GITHUB_TOKEN, OPENAI_API_KEY. Set them in your environment (never commit them).');
    expect((error as Error).message).not.toContain('SONAR_TOKEN');
  });

  it('starts a shift without SONAR_TOKEN', async () => {
    const { dir, configPath } = await tempRoot();
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    const github = { listBugIssues: vi.fn().mockResolvedValue([bugIssue({ number: 1, title: 'bug one' })]), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn().mockResolvedValue({ number: 99, url: 'https://example.test/issues/99' }) };
    const processIssue = vi.fn(async (): Promise<PipelineResult> => ({ ledger: newLedger(1, 'bug one'), outcome: 'needs_human' }));
    const runDurably = vi.fn(async (stages: any) => { await stages.scout(); await stages.processQueue(); return stages.report(); });

    const result = await runShiftStart({ config, env: { GITHUB_TOKEN: 'x', OPENAI_API_KEY: 'z' }, out: () => undefined, rootDir: dir, deps: { github, processIssue, runDurably } });

    expect(processIssue).toHaveBeenCalledTimes(1);
    // maxIssuesPerNight must not leak into maxReproAttempts.
    expect((processIssue.mock.calls[0] as unknown[])[2]).not.toHaveProperty('maxReproAttempts');
    expect(result.results).toHaveLength(1);
    expect(result.reportIssueUrl).toBe('https://example.test/issues/99');
  });

  it('dry-runs and writes shift state', async () => {
    const { dir, configPath } = await tempRoot();
    const issue = bugIssue({ number: 1, title: 'bug one' });
    const github = { listBugIssues: vi.fn().mockResolvedValue([issue]), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn() };
    const sink = makeIo();
    const result = await runShiftStart({ config: JSON.parse(await readFile(configPath, 'utf8')), env: { GITHUB_TOKEN: 'x', SONAR_TOKEN: 'y', OPENAI_API_KEY: 'z' }, out: sink.io.out, rootDir: dir, dryRun: true, deps: { github, runDurably: vi.fn(), processIssue: vi.fn() as never } });
    expect(result.dryRun).toBe(true);
    expect(sink.out.join('\n')).toContain('#1 score');
    expect(github.findOrCreateDraftPr).not.toHaveBeenCalled();
    expect(github.createReportIssue).not.toHaveBeenCalled();
    const shift = JSON.parse(await readFile(join(dir, '.proofwatch/shift.json'), 'utf8'));
    expect(shift.dryRun).toBe(true);
    expect(shift.endedAt).toBeTruthy();
  });

  it('runs the queue once, reports, and tracks spend', async () => {
    const { dir, configPath, ledgerDir, logDir } = await tempRoot();
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    await mkdir(ledgerDir, { recursive: true });
    await mkdir(logDir, { recursive: true });
    await writeFile(join(logDir, 'run-000.jsonl'), JSON.stringify({ ts: '2026-12-19T05:00:00.000Z', actor: 'proofwatch', event: 'start', detail: {} }) + '\n', 'utf8');
    const issues = [bugIssue({ number: 1, title: 'bug one' }), bugIssue({ number: 2, title: 'bug two' })];
    const github = { listBugIssues: vi.fn().mockResolvedValue(issues), findOrCreateDraftPr: vi.fn().mockResolvedValue({ number: 11, url: 'https://example.test/pr/11', created: true }), createReportIssue: vi.fn().mockResolvedValue({ number: 99, url: 'https://example.test/issues/99' }) };
    const processIssue = vi.fn(async (deps: any, issue: BugIssue): Promise<PipelineResult> => { deps.recordSpend(0.5); return { ledger: newLedger(issue.number, issue.title) as IssueLedger, outcome: 'pr_ready' }; });
    const runDurably = vi.fn(async (stages: any) => { await stages.scout(); await stages.processQueue(); await stages.processQueue(); await stages.gateSummary(); return stages.report(); });
    const result = await runShiftStart({ config, env: { GITHUB_TOKEN: 'x', SONAR_TOKEN: 'y', OPENAI_API_KEY: 'z', PYTHON_BIN: '/tmp/pw-venv/bin/python' }, out: () => undefined, rootDir: dir, deps: { github, processIssue, runDurably } });
    expect(processIssue).toHaveBeenCalledTimes(2);
    expect(github.createReportIssue).toHaveBeenCalledTimes(1);
    expect(result.results).toHaveLength(2);
    expect(result.reportPath).toContain(join(dir, 'reports'));
    expect(result.reportIssueUrl).toBe('https://example.test/issues/99');
    const reportExists = await readFile(result.reportPath!, 'utf8');
    expect(reportExists).toContain('# Morning Report');
    const shift = JSON.parse(await readFile(join(dir, '.proofwatch/shift.json'), 'utf8'));
    expect(shift.spentUsd).toBe(1);
    expect(shift.endedAt).toBeTruthy();
  });

  it('records each thrown issue as needs_human and still reports the reason', async () => {
    const { dir, configPath, ledgerDir, logDir } = await tempRoot();
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    const existing = transition(newLedger(1, 'bug one'), 'triaged');
    await saveLedger(ledgerDir, existing);
    const issues = [bugIssue({ number: 1, title: 'bug one' }), bugIssue({ number: 2, title: 'bug two' })];
    const github = { listBugIssues: vi.fn().mockResolvedValue(issues), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn().mockResolvedValue({ number: 99, url: 'https://example.test/issues/99' }) };
    const processIssue = vi.fn(async (_deps: unknown, issue: BugIssue): Promise<PipelineResult> => {
      throw new Error(issue.number === 1 ? 'git commit failed: Author identity unknown' : 'tirion crashed');
    });
    const runDurably = vi.fn(async (stages: any) => { await stages.scout(); await stages.processQueue(); return stages.report(); });
    const sink = makeIo();

    const result = await runShiftStart({ config, env: { GITHUB_TOKEN: 'x', SONAR_TOKEN: 'y', OPENAI_API_KEY: 'z' }, out: sink.io.out, rootDir: dir, deps: { github, processIssue, runDurably } as never });

    expect(processIssue).toHaveBeenCalledTimes(2);
    expect(result.results.map((entry) => entry.outcome)).toEqual(['needs_human', 'needs_human']);
    expect(sink.out.join('\n')).toContain('#1 error git commit failed: Author identity unknown');
    expect(sink.out.join('\n')).toContain('#2 error tirion crashed');

    const healed = JSON.parse(await readFile(join(ledgerDir, '1.json'), 'utf8')) as IssueLedger;
    expect(healed.state).toBe('needs_human');
    expect(healed.checkpoint).toBe(existing.checkpoint + 1);
    expect(healed.needsHumanReason).toContain('git commit failed: Author identity unknown');

    const created = JSON.parse(await readFile(join(ledgerDir, '2.json'), 'utf8')) as IssueLedger;
    expect(created.state).toBe('needs_human');
    expect(created.needsHumanReason).toContain('tirion crashed');

    const report = await readFile(result.reportPath!, 'utf8');
    expect(report).toContain('## Needs a human');
    expect(report).toContain('Reason: processIssue failed: git commit failed: Author identity unknown');
    expect(report).toContain('Reason: processIssue failed: tirion crashed');
  });

  it('keeps the queue going when recording a failure itself throws', async () => {
    const { dir, configPath, ledgerDir } = await tempRoot();
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    await mkdir(ledgerDir, { recursive: true });
    await writeFile(join(ledgerDir, '1.json'), '{ not a ledger', 'utf8');
    const issues = [bugIssue({ number: 1, title: 'bug one' }), bugIssue({ number: 2, title: 'bug two' })];
    const github = { listBugIssues: vi.fn().mockResolvedValue(issues), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn() };
    const processIssue = vi.fn(async (_deps: unknown, issue: BugIssue): Promise<PipelineResult> => {
      throw new Error(`boom ${issue.number}`);
    });
    const runDurably = vi.fn(async (stages: any) => { await stages.scout(); await stages.processQueue(); });
    const sink = makeIo();

    const result = await runShiftStart({ config, env: { GITHUB_TOKEN: 'x', SONAR_TOKEN: 'y', OPENAI_API_KEY: 'z' }, out: sink.io.out, rootDir: dir, deps: { github, processIssue, runDurably } as never });

    expect(processIssue).toHaveBeenCalledTimes(2);
    expect(result.results.map((entry) => entry.outcome)).toEqual(['needs_human', 'needs_human']);
    expect(result.results[0].ledger.state).toBe('needs_human');
    expect(sink.out.join('\n')).toContain('#1 error boom 1');
    expect(sink.out.join('\n')).toContain('#2 error boom 2');
  });

  it('rechecks ready branches after the queue when an interval is set', async () => {
    const { dir, configPath, ledgerDir } = await tempRoot();
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    const gatePassed = transition(transition(transition(transition(transition(transition(transition(newLedger(5, 'ready'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'), 'fix_verified_green'), 'gate_pending'), 'gate_passed');
    await saveLedger(ledgerDir, transition(withOutputs(gatePassed, { branch: 'fix/5' }), 'pr_ready'));
    const github = { listBugIssues: vi.fn().mockResolvedValue([bugIssue({ number: 1, title: 'bug one' })]), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn().mockResolvedValue({ number: 99, url: 'https://example.test/issues/99' }) };
    const processIssue = vi.fn(async (): Promise<PipelineResult> => ({ ledger: newLedger(1, 'bug one'), outcome: 'pr_ready' }));
    const runDurably = vi.fn(async (stages: any) => { await stages.scout(); await stages.processQueue(); return stages.report(); });
    const sink = makeIo();
    await runShiftStart({ config, env: { GITHUB_TOKEN: 'x', SONAR_TOKEN: 'y', OPENAI_API_KEY: 'z' }, out: sink.io.out, rootDir: dir, recheckIntervalMs: 45 * 60000, recheckUntilMs: 0, deps: { github, processIssue, runDurably } });
    expect(sink.out.join('\n')).toContain('recheck cycles 0 · checks 0 · failing 0');
  });

  it('filters by issue and errors when issue is missing', async () => {
    const { dir, configPath } = await tempRoot();
    const github = { listBugIssues: vi.fn().mockResolvedValue([bugIssue({ number: 3, title: 'three' })]), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn() };
    await expect(runShiftStart({ config: JSON.parse(await readFile(configPath, 'utf8')), env: { GITHUB_TOKEN: 'x', SONAR_TOKEN: 'y', OPENAI_API_KEY: 'z' }, rootDir: dir, issue: 99, deps: { github, processIssue: vi.fn() as never, runDurably: vi.fn() as never } })).rejects.toThrow('Issue #99 not found');
  });

  it('resumes from unfinished state', async () => {
    const { dir, configPath } = await tempRoot();
    await mkdir(join(dir, '.proofwatch'), { recursive: true });
    await writeFile(join(dir, '.proofwatch', 'shift.json'), JSON.stringify({ shiftId: 'shift-old', startedAt: '2026-12-19T00:00:00.000Z', spentUsd: 2, spendCapUsd: 12, crashes: 1, resumes: 0, dryRun: false }), 'utf8');
    const github = { listBugIssues: vi.fn().mockResolvedValue([bugIssue({ number: 1, title: 'one' })]), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn() };
    const result = await runShiftStart({ config: JSON.parse(await readFile(configPath, 'utf8')), env: { GITHUB_TOKEN: 'x', SONAR_TOKEN: 'y', OPENAI_API_KEY: 'z' }, rootDir: dir, dryRun: true, deps: { github, processIssue: vi.fn() as never, runDurably: vi.fn() as never } });
    const shift = JSON.parse(await readFile(join(dir, '.proofwatch/shift.json'), 'utf8'));
    expect(shift.resumes).toBe(1);
    expect(result.shiftId).toMatch(/^shift-/);
  });

  it('passes retry to the pipeline only when the flag is set', async () => {
    const { dir, configPath } = await tempRoot();
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    const github = { listBugIssues: vi.fn().mockResolvedValue([bugIssue({ number: 1, title: 'bug one' })]), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn().mockResolvedValue({ number: 99, url: 'https://example.test/issues/99' }) };
    const processIssue = vi.fn(async (_deps: unknown, _issue: BugIssue, pipeline: { retry?: boolean }): Promise<PipelineResult> => ({ ledger: newLedger(1, 'bug one'), outcome: 'pr_ready' }));
    const runDurably = vi.fn(async (stages: any) => { await stages.scout(); await stages.processQueue(); return stages.report(); });

    await runShiftStart({ config, env: { GITHUB_TOKEN: 'x', OPENAI_API_KEY: 'z' }, out: () => undefined, rootDir: dir, retry: true, deps: { github, processIssue, runDurably } });
    await runShiftStart({ config, env: { GITHUB_TOKEN: 'x', OPENAI_API_KEY: 'z' }, out: () => undefined, rootDir: dir, deps: { github, processIssue, runDurably } });

    expect(processIssue.mock.calls[0][2].retry).toBe(true);
    expect(processIssue.mock.calls[1][2].retry).toBeUndefined();
  });

  it('pushes through the GitHub API when a token is set and through git otherwise', async () => {
    const { dir, configPath } = await tempRoot();
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    const pushWorktreeBranch = vi.fn(async () => ({ branch: 'proofwatch/issue-1', sha: 'sha-1' }));
    const github = { listBugIssues: vi.fn().mockResolvedValue([]), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn(), pushWorktreeBranch };
    const ctx = { rootDir: dir, shiftPath: join(dir, '.proofwatch', 'shift.json'), shiftState: { spentUsd: 0, queue: Promise.resolve() }, shiftId: 'shift-test' };

    const withToken = buildCrewDeps({ config, env: { GITHUB_TOKEN: 'x' }, deps: { github } }, ctx);
    await withToken.pushBranch('/work/tree', 'proofwatch/issue-1');
    expect(pushWorktreeBranch).toHaveBeenCalledWith('/work/tree', 'proofwatch/issue-1');

    const withoutToken = buildCrewDeps({ config, env: {}, deps: { github } }, ctx);
    await expect(withoutToken.pushBranch(dir, 'proofwatch/issue-1')).rejects.toThrow(/git push failed/);
    expect(pushWorktreeBranch).toHaveBeenCalledTimes(1);
  });

  it('measures diff stats from the merge base so a committed fix is never zero', async () => {
    const { dir, configPath } = await tempRoot();
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    const repo = join(dir, 'target');
    await mkdir(repo, { recursive: true });
    const git = (args: string[]) => execa('git', args, { cwd: repo, reject: false });
    await git(['init', '-b', 'main']);
    await git(['config', 'user.name', 'Proofwatch Test']);
    await git(['config', 'user.email', 'test@example.com']);
    await writeFile(join(repo, 'README.md'), 'hello\n', 'utf8');
    await git(['add', 'README.md']);
    await git(['commit', '-m', 'initial']);
    const base = (await git(['rev-parse', 'HEAD'])).stdout.trim();
    await git(['update-ref', 'refs/remotes/origin/master', base]);
    await writeFile(join(repo, 'fix.py'), 'fixed\n', 'utf8');
    await git(['add', 'fix.py']);
    await git(['commit', '-m', 'proofwatch: fix #1']);

    const ctx = { rootDir: dir, shiftPath: join(dir, '.proofwatch', 'shift.json'), shiftState: { spentUsd: 0, queue: Promise.resolve() }, shiftId: 'shift-diff' };
    const crewDeps = buildCrewDeps({ config, env: {}, deps: { github: { listBugIssues: vi.fn(), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn() } } }, ctx);

    // The rehearsal bug: a committed fix measured against HEAD reports nothing changed.
    expect(await diffStats(repo, 'HEAD')).toEqual({ filesChanged: 0, insertions: 0, deletions: 0 });
    expect(await crewDeps.diffStats(repo)).toEqual({ filesChanged: 1, insertions: 1, deletions: 0 });
  });

  it('reports the timeline from the run log the crew wrote', async () => {
    const { dir, configPath, logDir } = await tempRoot();
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    const github = { listBugIssues: vi.fn().mockResolvedValue([bugIssue({ number: 1, title: 'bug one' })]), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn().mockResolvedValue({ number: 99, url: 'https://example.test/issues/99' }) };
    const processIssue = vi.fn(async (deps: { log: (entry: { actor: string; issue?: number; event: string; cp?: number }) => Promise<void> }, bug: BugIssue): Promise<PipelineResult> => {
      await deps.log({ actor: 'omega', issue: bug.number, event: 'repro_verified_failing', cp: 3 });
      return { ledger: newLedger(bug.number, bug.title), outcome: 'pr_ready' };
    });
    const runDurably = vi.fn(async (stages: any) => { await stages.scout(); await stages.processQueue(); return stages.report(); });
    const startedAt = new Date('2026-12-19T05:00:00.000Z');

    const result = await runShiftStart({ config, env: { GITHUB_TOKEN: 'x', SONAR_TOKEN: 'y', OPENAI_API_KEY: 'z' }, out: () => undefined, rootDir: dir, now: () => startedAt, deps: { github, processIssue: processIssue as never, runDurably } });

    expect(result.shiftId).toBe('shift-20261219-050000');
    expect(await readdir(logDir)).toEqual([`run-${result.shiftId}.jsonl`]);
    const report = await readFile(result.reportPath!, 'utf8');
    expect(report).toContain('omega · #1 · repro_verified_failing · (cp 3)');
  });
});

describe('runCli start', () => {
  it('accepts dry run and rejects bad flags', async () => {
    const { dir, configPath } = await tempRoot();
    const sink = makeIo();
    const code = await runCli(['shift', 'start', '--dry-run'], sink.io, configPath, { env: { GITHUB_TOKEN: 'x', SONAR_TOKEN: 'y', OPENAI_API_KEY: 'z' }, startDeps: { github: { listBugIssues: vi.fn().mockResolvedValue([]), findOrCreateDraftPr: vi.fn(), createReportIssue: vi.fn() }, processIssue: vi.fn() as never, runDurably: vi.fn() as never } });
    expect(code).toBe(0);
    expect(() => parseStartArgs(['--bad'])).toThrow('Unknown flag: --bad');
  });

  it('returns 1 for missing tokens', async () => {
    const { configPath } = await tempRoot();
    const sink = makeIo();
    const code = await runCli(['shift', 'start'], sink.io, configPath, { env: { GITHUB_TOKEN: '', SONAR_TOKEN: '', OPENAI_API_KEY: '' } });
    expect(code).toBe(1);
    expect(sink.err.join('\n')).toContain('Missing required environment variable(s): GITHUB_TOKEN, OPENAI_API_KEY');
    expect(sink.err.join('\n')).not.toContain('SONAR_TOKEN');
  });
});
