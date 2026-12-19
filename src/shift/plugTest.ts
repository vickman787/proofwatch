import { mkdtemp, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { isTerminal, loadLedger, newLedger, transition, withOutputs, type IssueLedger, type IssueState } from '../ledger/ledger.js';
import type { CrewDeps, PipelineResult } from '../crew/types.js';
import type { BugIssue, DraftPrResult } from '../tools/github.js';
import { runShiftStart } from './start.js';

const DEFAULT_DELAY_MS = 400;
const KILL_POLL_INTERVAL_MS = 50;
const KILL_DEADLINE_MS = 30000;
const RESUME_TIMEOUT_MS = 60000;
const PLUG_ISSUE: BugIssue = {
  number: 431,
  title: 'Fixture bug: shift resume',
  body: [
    'After a shift is interrupted and resumed, the resume plan reports the wrong state for an issue that was already mid-pipeline.',
    '',
    'Steps to reproduce:',
    '1. Start a shift with a single bug issue and let it reach `repro_writing`.',
    '2. Kill the process while the repro test is still being written.',
    '3. Run `proofwatch shift resume` in the same repo.',
    '',
    'Expected: the resumed shift continues the issue from its last checkpoint and opens exactly one draft PR.',
    'Actual: resume starts the issue over from `triaged` and opens a second draft PR for the same issue.',
    '',
    '```bash',
    'proofwatch shift start --issue 431',
    'kill -9 <pid>',
    'proofwatch shift resume',
    '```',
    '',
    'Ledger excerpt after the second resume:',
    '',
    '```json',
    '{ "issueNumber": 431, "state": "triaged", "checkpoint": 1 }',
    '```'
  ].join('\n'),
  labels: ['bug'],
  url: 'https://example.invalid/issues/431',
  createdAt: '2026-12-19T00:00:00Z',
  comments: 0
};

function repoRoot(): string {
  return resolve(dirname(new URL(import.meta.url).pathname), '..', '..');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readAttempts(rootDir: string): Promise<{ attempts: number; creates: number; reportCreates: number; pr: { number: number; url: string } | null }> {
  try {
    return JSON.parse(await readFile(join(rootDir, 'pr-attempts.json'), 'utf8')) as { attempts: number; creates: number; reportCreates: number; pr: { number: number; url: string } | null };
  } catch {
    return { attempts: 0, creates: 0, reportCreates: 0, pr: null };
  }
}

async function writeAttempts(rootDir: string, value: { attempts: number; creates: number; reportCreates: number; pr: { number: number; url: string } | null }): Promise<void> {
  await writeFile(join(rootDir, 'pr-attempts.json'), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/**
 * Rewrites the fixture ledger the way the plug test's kill poller reads it. The write is atomic
 * (temp file plus rename) because the plug test SIGKILLs this process mid-run: a plain `writeFile`
 * truncates the target first, so a kill during the write can leave a zero-byte ledger that the
 * resumed shift cannot parse.
 */
async function ensureLedger(rootDir: string, ledger: IssueLedger): Promise<void> {
  const dir = join(rootDir, '.proofwatch', 'ledger');
  await mkdir(dir, { recursive: true });
  const finalPath = join(dir, `${ledger.issueNumber}.json`);
  const tmpPath = `${finalPath}.tmp-fixture-${process.pid}-${ledger.checkpoint}`;
  await writeFile(tmpPath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  await rename(tmpPath, finalPath);
}

export async function runFixtureShift(rootDir: string, out?: (l: string) => void): Promise<void> {
  const delayMs = Number.parseInt(process.env.PLUG_FIXTURE_DELAY_MS ?? '', 10) || DEFAULT_DELAY_MS;
  const config = { forkRepo: 'fixture/proofwatch-target', sonarProjectKey: 'fixture', ledgerDir: '.proofwatch/ledger', logDir: 'logs', spendCapUsd: 20, issueLabel: 'bug', maxIssuesPerNight: 15, reportBy: '06:00', model: 'fortytwo:deepseek/deepseek-v4.1-flash-1017', tirionModel: 'gpt-5.4-mini', tirionBinary: 'tirion' } as const;
  const github = {
    async listBugIssues() { return [PLUG_ISSUE]; },
    async findOrCreateDraftPr() {
      const current = await readAttempts(rootDir);
      current.attempts += 1;
      if (current.creates === 0) {
        current.creates = 1;
        current.pr = { number: 7, url: 'https://example.invalid/pull/7' };
      }
      await writeAttempts(rootDir, current);
      return { number: 7, url: 'https://example.invalid/pull/7', created: current.creates === 1 && current.attempts === 1 } satisfies DraftPrResult;
    },
    async createReportIssue() {
      const current = await readAttempts(rootDir);
      current.reportCreates += 1;
      await writeAttempts(rootDir, current);
      return { number: 8, url: 'https://example.invalid/issues/8' };
    }
  };
  const processIssue = async (deps: CrewDeps, issue: BugIssue): Promise<PipelineResult> => {
    let ledger = (await deps.loadLedger(issue.number)) ?? newLedger(issue.number, issue.title);
    if (ledger.state === 'queued') { ledger = transition(ledger, 'triaged'); await deps.saveLedger(ledger); }
    await ensureLedger(rootDir, ledger);
    while (ledger.state !== 'pr_ready' && ledger.state !== 'not_reproducible' && ledger.state !== 'needs_human') {
      if (ledger.state === 'triaged') { ledger = transition(ledger, 'repro_writing'); await deps.saveLedger(ledger); await ensureLedger(rootDir, ledger); continue; }
      if (ledger.state === 'repro_writing') { await sleep(delayMs); ledger = transition(ledger, 'repro_verified_failing'); await deps.saveLedger(ledger); await ensureLedger(rootDir, ledger); continue; }
      if (ledger.state === 'repro_verified_failing') { ledger = transition(ledger, 'fix_writing'); await deps.saveLedger(ledger); await ensureLedger(rootDir, ledger); continue; }
      if (ledger.state === 'fix_writing') { ledger = transition(ledger, 'fix_verified_green'); await deps.saveLedger(ledger); await ensureLedger(rootDir, ledger); continue; }
      if (ledger.state === 'fix_verified_green') {
        const pr = await deps.findOrCreateDraftPr({ branch: 'proofwatch/issue-431', title: 'fixture', body: 'fixture' });
        ledger = withOutputs(ledger, { prNumber: pr.number, prUrl: pr.url, branch: 'proofwatch/issue-431', gateStatus: 'OK', testPath: 'tests/test_fixture.py' });
        await deps.saveLedger(ledger);
        await ensureLedger(rootDir, ledger);
        ledger = transition(ledger, 'gate_pending');
        await deps.saveLedger(ledger);
        await ensureLedger(rootDir, ledger);
        continue;
      }
      if (ledger.state === 'gate_pending') { ledger = transition(ledger, 'gate_passed'); await deps.saveLedger(ledger); await ensureLedger(rootDir, ledger); continue; }
      if (ledger.state === 'gate_passed') { ledger = transition(ledger, 'pr_ready'); await deps.saveLedger(ledger); await ensureLedger(rootDir, ledger); }
    }
    await ensureLedger(rootDir, ledger);
    return { ledger, outcome: ledger.state === 'pr_ready' ? 'pr_ready' : 'skipped_terminal' };
  };
  const startDeps = { github, processIssue, runDurably: async (stages: any) => { await stages.scout(); await stages.processQueue(); await stages.gateSummary(); await stages.report(); return { workerId: 'fixture', dispatched: 1 }; } };
  await runShiftStart({ config, env: { PLUG_FIXTURE_DELAY_MS: String(delayMs), GITHUB_TOKEN: 'x', SONAR_TOKEN: 'y', OPENAI_API_KEY: 'z' }, out, rootDir, deps: startDeps });
}

interface FixtureExit {
  exitCode: number | null;
  signal: string | null;
  killedState?: IssueState;
  killedCheckpoint?: number;
}

export async function runPlugTest(options?: { rootDir?: string; out?: (l: string) => void; keepRoot?: boolean }): Promise<{ pass: boolean; evidence: string[]; rootDir: string }> {
  const rootDir = options?.rootDir ?? await mkdtemp(join(tmpdir(), 'proofwatch-plug-'));
  await mkdir(join(rootDir, '.proofwatch', 'ledger'), { recursive: true });
  await mkdir(rootDir, { recursive: true });
  const evidence: string[] = [];
  const repo = repoRoot();
  const args = ['--import', 'tsx', join(repo, 'src/index.ts'), 'shift', 'plug-fixture', '--root', rootDir];
  const env = { ...process.env, PLUG_FIXTURE_DELAY_MS: '600' };
  const push = (line: string) => { evidence.push(line); options?.out?.(line); };
  let resumeTimedOut = false;
  const spawnFixture = (killMidRun: boolean, timeoutMs?: number): Promise<FixtureExit> => new Promise<FixtureExit>((resolveExit) => {
    const child = spawn(process.execPath, args, { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let settled = false;
    let killedState: IssueState | undefined;
    let killedCheckpoint: number | undefined;
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      resumeTimedOut = true;
      push(`FAIL resume child timed out after ${timeoutMs}ms, killing it`);
      child.kill('SIGKILL');
    }, timeoutMs);
    const finish = (exitCode: number | null, signal: string | null): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolveExit({ exitCode, signal, ...(killedState === undefined ? {} : { killedState, killedCheckpoint }) });
    };
    child.stdout.on('data', (b: Buffer | string) => push(String(b).trimEnd()));
    child.stderr.on('data', (b: Buffer | string) => push(String(b).trimEnd()));
    child.on('error', (error: Error) => { push(`FAIL child spawn error ${error.message}`); finish(null, null); });
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => finish(code, signal ?? null));
    if (!killMidRun) return;
    void (async () => {
      const ledgerPath = join(rootDir, '.proofwatch/ledger/431.json');
      const deadline = Date.now() + KILL_DEADLINE_MS;
      while (!settled && Date.now() < deadline) {
        try {
          const current = JSON.parse(await readFile(ledgerPath, 'utf8')) as IssueLedger;
          if (current.checkpoint >= 2 && !isTerminal(current.state)) {
            killedState = current.state;
            killedCheckpoint = current.checkpoint;
            child.kill('SIGKILL');
            break;
          }
        } catch {
          // ledger file not written yet (or mid-rewrite); keep polling
        }
        await sleep(KILL_POLL_INTERVAL_MS);
      }
    })();
  });

  const killed = await spawnFixture(true);
  const killObserved = killed.killedState !== undefined;
  push(killObserved ? `PASS killed mid-run at state ${killed.killedState} checkpoint ${killed.killedCheckpoint ?? 0}` : 'FAIL killed mid-run never happened');
  push(`INFO first child ended ${killed.exitCode === null ? `via signal ${killed.signal ?? 'unknown'}` : `with code ${killed.exitCode}`} (expected after the kill)`);
  const resumed = await spawnFixture(false, RESUME_TIMEOUT_MS);
  const resumeOk = !resumeTimedOut && resumed.exitCode === 0;
  push(resumeOk ? 'PASS resume exit 0' : `FAIL resume exit ${resumed.exitCode === null ? `signal ${resumed.signal ?? 'unknown'}` : resumed.exitCode}`);
  const ledger = await loadLedger(join(rootDir, '.proofwatch/ledger'), 431);
  const attempts = await readAttempts(rootDir);
  const shiftPath = join(rootDir, '.proofwatch/shift.json');
  const shift = existsSync(shiftPath) ? JSON.parse(await readFile(shiftPath, 'utf8')) as { resumes?: number; endedAt?: string } : {};
  const logFiles = await readdir(join(rootDir, 'logs')).catch(() => [] as string[]);
  push(`${ledger?.state === 'pr_ready' ? 'PASS' : 'FAIL'} ledger state ${ledger?.state ?? 'missing'}`);
  push(`${attempts.creates === 1 ? 'PASS' : 'FAIL'} pr creates===1`);
  push(`${(shift.resumes ?? 0) >= 1 && Boolean(shift.endedAt) ? 'PASS' : 'FAIL'} shift resumes>=1 endedAt=${shift.endedAt ? 'yes' : 'no'}`);
  let logParseOk = true;
  for (const file of logFiles) {
    const contents = await readFile(join(rootDir, 'logs', file), 'utf8');
    try {
      for (const line of contents.split(/\r?\n/).filter(Boolean)) JSON.parse(line);
    } catch {
      logParseOk = false;
    }
  }
  push(`${logParseOk ? 'PASS' : 'FAIL'} run log JSONL parseable`);
  const pass = killObserved && resumeOk && ledger?.state === 'pr_ready' && attempts.creates === 1 && (shift.resumes ?? 0) >= 1 && Boolean(shift.endedAt) && logParseOk;
  push(pass ? 'PLUG TEST PASS' : 'PLUG TEST FAIL');
  return { pass, evidence, rootDir };
}
