import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { ProofwatchConfig } from '../config.js';
import type { CrewDeps, PipelineResult } from '../crew/types.js';
import { rankIssues, type RankedIssue } from '../crew/scout.js';
import { buildMorningReport, renderMorningReportMarkdown } from '../crew/reporter.js';
import { runRegressionRechecks } from '../crew/recheck.js';
import { runShiftDurably, errorTail, type ShiftStages } from '../crew/omega.js';
import type { BugIssue, DraftPrResult } from '../tools/github.js';
import { GithubFork } from '../tools/github.js';
import { diffBaseRef as gitDiffBaseRef, diffStats as gitDiffStats, ensureTargetClone as gitEnsureTargetClone, ensureWorktree as gitEnsureWorktree, changedFiles as gitChangedFiles, commitAll as gitCommitAll, pushBranch as gitPushBranch } from '../tools/git.js';
import { resolveTirionSettings, runTirion } from '../tools/tirion.js';
import { runPytest, runSingleTest as runSingleTestTool, isCollectionError } from '../tools/tests.js';
import { SonarClient } from '../tools/sonar.js';
import { isTerminal, markNeedsHuman, newLedger, loadLedger as loadLedgerFile, listLedgers, saveLedger as saveLedgerFile, type IssueLedger } from '../ledger/ledger.js';
import { RunLog, runLogFileName, type LogActor } from '../ledger/log.js';

export interface ShiftRuntimeDeps {
  github: { listBugIssues(label?: string): Promise<BugIssue[]>; findOrCreateDraftPr(o: { branch: string; title: string; body: string; base?: string }): Promise<DraftPrResult>; createReportIssue(o: { title: string; body: string }): Promise<{ number: number; url: string }>; pushWorktreeBranch?(worktreeDir: string, branch: string): Promise<{ branch: string; sha: string }> };
  processIssue: typeof import('../crew/pipeline.js').processIssue;
  runDurably: typeof runShiftDurably;
  tirionCall?: CrewDeps['tirion'];
  ensureTargetClone?: (dir: string, forkRepo: string) => Promise<string>;
}

export interface ShiftStartOptions {
  config: ProofwatchConfig;
  env?: NodeJS.ProcessEnv;
  out?: (line: string) => void;
  now?: () => Date;
  dryRun?: boolean;
  recheckIntervalMs?: number;
  recheckUntilMs?: number;
  maxIssues?: number;
  issue?: number;
  rootDir?: string;
  retry?: boolean;
  deps?: Partial<ShiftRuntimeDeps>;
}

export interface StartArgs {
  maxIssues?: number;
  dryRun?: boolean;
  issue?: number;
  recheckIntervalMs?: number;
  retry?: boolean;
}

export function parseStartArgs(args: string[]): StartArgs {
  const result: StartArgs = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--dry-run') { result.dryRun = true; continue; }
    if (arg === '--retry') { result.retry = true; continue; }
    if (arg === '--max-issues' || arg === '--issue' || arg === '--recheck-minutes') {
      const value = args[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      const parsed = Number.parseInt(value, 10);
      if (!Number.isInteger(parsed) || parsed <= 0 || String(parsed) !== value.trim()) throw new Error(`Invalid value for ${arg}: ${value}`);
      if (arg === '--max-issues') result.maxIssues = parsed;
      else if (arg === '--issue') result.issue = parsed;
      else result.recheckIntervalMs = parsed * 60000;
      i += 1;
      continue;
    }
    throw new Error(`Unknown flag: ${arg}`);
  }
  return result;
}

function utcShiftId(now: Date): string {
  return `shift-${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}-${String(now.getUTCHours()).padStart(2, '0')}${String(now.getUTCMinutes()).padStart(2, '0')}${String(now.getUTCSeconds()).padStart(2, '0')}`;
}

const REPORT_CAP_MS = 12 * 60 * 60 * 1000;

export function nextReportTimeMs(reportBy: string, nowDate: Date): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(reportBy);
  if (!match) throw new Error(`Invalid reportBy time: ${reportBy}`);
  const target = new Date(nowDate.getTime());
  target.setHours(Number(match[1]), Number(match[2]), 0, 0);
  if (target.getTime() <= nowDate.getTime()) target.setDate(target.getDate() + 1);
  return Math.min(target.getTime(), nowDate.getTime() + REPORT_CAP_MS);
}

async function atomicJsonWrite(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(tmp, path);
}


function missingTokens(env: NodeJS.ProcessEnv, dryRun: boolean, deps: Partial<ShiftRuntimeDeps>): string[] {
  const missing: string[] = [];
  if (!dryRun && !deps.github && !env.GITHUB_TOKEN) missing.push('GITHUB_TOKEN');
  if (!dryRun && !deps.tirionCall) {
    const provider = env.PROOFWATCH_TIRION_PROVIDER_PROFILE;
    if (provider === 'openai_compatible') {
      if (!env.FORTYTWO_API_KEY) missing.push('FORTYTWO_API_KEY');
    } else if (!env.OPENAI_API_KEY) {
      missing.push('OPENAI_API_KEY');
    }
  }
  if (!dryRun && deps.processIssue && !env.GITHUB_TOKEN) missing.push('GITHUB_TOKEN');
  return missing;
}

function tokenErrorMessage(missing: string[]): string {
  return `Missing required environment variable(s): ${missing.join(', ')}. Set them in your environment (never commit them).`;
}

/**
 * Records a queue failure on the issue's own ledger, so the morning report built from ledgers can
 * never lose it: a non-terminal ledger is marked needs_human, and an issue with no ledger gets a
 * fresh one. A terminal ledger already carries its outcome and is left alone.
 */
async function recordIssueError(crewDeps: CrewDeps, issue: BugIssue, reason: string): Promise<IssueLedger> {
  const existing = await crewDeps.loadLedger(issue.number);
  if (existing) {
    if (isTerminal(existing.state)) return existing;
    const marked = markNeedsHuman(existing, reason);
    await crewDeps.saveLedger(marked);
    return marked;
  }
  const marked = markNeedsHuman(newLedger(issue.number, issue.title), reason);
  await crewDeps.saveLedger(marked);
  return marked;
}

export function buildCrewDeps(options: ShiftStartOptions, ctx: { rootDir: string; shiftPath: string; shiftState: { spentUsd: number; queue: Promise<void> }; shiftId: string }): CrewDeps {
  const env = options.env ?? process.env;
  const config = options.config;
  const rootDir = ctx.rootDir;
  const issueLedgerDir = config.ledgerDir.startsWith('/') ? config.ledgerDir : resolve(rootDir, config.ledgerDir);
  const logDir = config.logDir.startsWith('/') ? config.logDir : resolve(rootDir, config.logDir);
  const targetDir = resolve(rootDir, '.proofwatch/target');
  const worktreesDir = resolve(rootDir, '.proofwatch/worktrees');
  const omegaStore = resolve(rootDir, '.proofwatch/omega-store');
  void omegaStore;
  const runLogPath = resolve(logDir, runLogFileName(ctx.shiftId));
  const runLog = new RunLog(runLogPath);
  const sonar = new SonarClient({ token: env.SONAR_TOKEN });
  const github = options.deps?.github ?? new GithubFork({ forkRepo: config.forkRepo, token: env.GITHUB_TOKEN });
  const recordSpend = (usd: number): void => {
    ctx.shiftState.spentUsd += usd;
    void atomicJsonWrite(ctx.shiftPath, { spentUsd: ctx.shiftState.spentUsd }).catch(() => undefined);
  };
  return {
    tirion: async (prompt, cwd, issue) => {
      const settings = resolveTirionSettings(config, env);
      const result = await runTirion({ prompt, cwd, binaryPath: settings.binaryPath, providerProfile: settings.providerProfile, model: settings.model, env });
      return { ok: result.ok, finalText: result.finalText, costUsd: result.costUsd, error: result.error };
    },
    runSingleTest: async (cwd, testPath) => runSingleTestTool({ cwd, testPath, pythonBin: env.PYTHON_BIN }),
    runSuite: async (cwd) => runPytest({ cwd, pythonBin: env.PYTHON_BIN }),
    isCollectionError,
    ensureWorktree: async (issue, branch) => {
      const ensureTarget = options.deps?.ensureTargetClone ?? gitEnsureTargetClone;
      const repoDir = await ensureTarget(targetDir, config.forkRepo);
      const worktreeDir = resolve(worktreesDir, `issue-${issue.number}`);
      await gitEnsureWorktree({ repoDir, worktreeDir, branch });
      return worktreeDir;
    },
    changedFiles: (cwd) => gitChangedFiles(cwd, 'HEAD'),
    commitAll: gitCommitAll,
    pushBranch: async (cwd, branch) => {
      // A git https push cannot carry a vault-surrogate bearer token, so a token is pushed
      // through the GitHub Git Data API instead; without one the plain git push still runs.
      const pushWorktree = github.pushWorktreeBranch;
      if (env.GITHUB_TOKEN && pushWorktree) {
        await pushWorktree.call(github, cwd, branch);
        return;
      }
      await gitPushBranch(cwd, branch, 'origin', { env });
    },
    diffStats: async (cwd) => {
      try {
        // A fix is measured from the merge base with the base branch: the fix is already committed
        // when this runs, so diffing against HEAD would report zero files.
        return await gitDiffStats(cwd, await gitDiffBaseRef(cwd));
      } catch {
        return { filesChanged: 0, insertions: 0, deletions: 0 };
      }
    },
    findOrCreateDraftPr: (o) => github.findOrCreateDraftPr(o),
    pollGate: (pullRequest) => sonar.pollGate({ projectKey: config.sonarProjectKey, pullRequest }),
    sonarIssues: (pullRequest) => sonar.getIssues(config.sonarProjectKey, pullRequest),
    loadLedger: (issueNumber) => loadLedgerFile(issueLedgerDir, issueNumber),
    saveLedger: async (ledger) => { await saveLedgerFile(issueLedgerDir, ledger); },
    log: async (entry) => { await runLog.append({ actor: (entry.actor as LogActor) ?? 'proofwatch', issue: entry.issue, event: entry.event, cp: entry.cp, detail: entry.detail }); },
    spentUsd: () => ctx.shiftState.spentUsd,
    recordSpend
  };
}

export async function runShiftStart(options: ShiftStartOptions): Promise<{ shiftId: string; dryRun: boolean; ranked: RankedIssue[]; results: PipelineResult[]; reportPath?: string; reportIssueUrl?: string; spentUsd: number }> {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => new Date());
  const deps = options.deps ?? {};
  const rootDir = options.rootDir ? resolve(options.rootDir) : process.cwd();
  const dryRun = options.dryRun ?? false;
  const missing = missingTokens(env, dryRun, deps);
  if (missing.length > 0) throw new Error(tokenErrorMessage(missing));
  const startedAt = now();
  const shiftId = utcShiftId(startedAt);
  const shiftPath = resolve(rootDir, '.proofwatch/shift.json');
  let shift = { shiftId, startedAt: startedAt.toISOString(), spentUsd: 0, spendCapUsd: options.config.spendCapUsd, crashes: 0, resumes: 0, dryRun } as { shiftId: string; startedAt: string; endedAt?: string; spentUsd: number; spendCapUsd: number; crashes: number; resumes: number; dryRun: boolean };
  try {
    const previous = JSON.parse(await readFile(shiftPath, 'utf8')) as Partial<typeof shift>;
    if (!previous.endedAt) shift = { ...shift, resumes: (previous.resumes ?? 0) + 1, crashes: previous.crashes ?? 0, spentUsd: previous.spentUsd ?? 0 };
  } catch {}
  await atomicJsonWrite(shiftPath, shift);
  const out = options.out ?? (() => undefined);
  const github = deps.github ?? new GithubFork({ forkRepo: options.config.forkRepo, token: env.GITHUB_TOKEN });
  const issues = await github.listBugIssues(options.config.issueLabel);
  if (options.issue && !issues.some((issue) => issue.number === options.issue)) throw new Error(`Issue #${options.issue} not found`);
  const filtered = options.issue ? issues.filter((issue) => issue.number === options.issue) : issues;
  const ranked = rankIssues(filtered, { maxIssues: options.maxIssues ?? options.config.maxIssuesPerNight });
  const processIssue = deps.processIssue ?? (await import('../crew/pipeline.js')).processIssue;
  out(`shift ${shiftId}`);
  out(`fork ${options.config.forkRepo}`);
  out(`ranked ${ranked.length}`);
  for (const item of ranked) out(`#${item.issue.number} score ${item.score} ${item.issue.title}`);
  const results: PipelineResult[] = [];
  if (dryRun) {
    await atomicJsonWrite(shiftPath, { ...shift, endedAt: now().toISOString(), dryRun: true });
    return { shiftId, dryRun: true, ranked, results, spentUsd: shift.spentUsd };
  }
  const shiftState = { spentUsd: shift.spentUsd, queue: Promise.resolve() };
  const crewDeps = buildCrewDeps(options, { rootDir, shiftPath, shiftState, shiftId });
  let reportPath: string | undefined;
  let reportIssueUrl: string | undefined;
  const stageContext = { shiftId, startedAt: shift.startedAt, spentUsd: shiftState.spentUsd, spendCapUsd: shift.spendCapUsd };
  let scoutRan = false;
  let queueRan = false;
  let reportRan = false;
  const stages: ShiftStages = {
    scout: async () => {
      if (scoutRan) return ranked;
      scoutRan = true;
      return ranked;
    },
    processQueue: async () => {
      if (queueRan) return results;
      queueRan = true;
      for (const item of ranked) {
        try {
          const result = await processIssue(crewDeps, item.issue, { spendCapUsd: options.config.spendCapUsd, maxReproAttempts: options.config.maxIssuesPerNight, retry: options.retry });
          results.push(result);
          out(`#${item.issue.number} ${result.outcome}`);
        } catch (error) {
          // A thrown issue must end loud and in the ledger, never as a silent skip: the shift keeps
          // going to the next issue, and the failure is what the morning report shows.
          const detail = errorTail(error);
          const reason = `processIssue failed: ${detail}`;
          out(`#${item.issue.number} error ${detail}`);
          try {
            await crewDeps.log({ actor: 'proofwatch', issue: item.issue.number, event: 'issue_error', detail: { error: detail } });
          } catch {
            // Logging the failure must never mask it.
          }
          let ledger: IssueLedger;
          try {
            ledger = await recordIssueError(crewDeps, item.issue, reason);
          } catch {
            // Recording must never mask the original error or kill the queue: keep an in-memory record.
            ledger = markNeedsHuman(newLedger(item.issue.number, item.issue.title), reason);
          }
          results.push({ ledger, outcome: 'needs_human' });
        }
      }
      const recheckIntervalMs = options.recheckIntervalMs;
      if (recheckIntervalMs && recheckIntervalMs > 0) {
        const ledgers = await listLedgers(resolve(rootDir, options.config.ledgerDir));
        const untilMs = options.recheckUntilMs ?? startedAt.getTime() + recheckIntervalMs;
        const recheck = await runRegressionRechecks(
          ledgers,
          {
            runSuite: async (cwd) => {
              const suite = await crewDeps.runSuite(cwd);
              return { passed: suite.passed, output: suite.output };
            },
            worktreeFor: (ledger) => resolve(rootDir, '.proofwatch/worktrees', `issue-${ledger.issueNumber}`),
            log: (entry) => crewDeps.log(entry),
            now: () => Date.now(),
            sleep: (ms) => new Promise<void>((done) => { setTimeout(done, ms); })
          },
          { intervalMs: recheckIntervalMs, untilMs }
        );
        const failed = recheck.checks.filter((check) => !check.passed).length;
        out(`recheck cycles ${recheck.cycles} · checks ${recheck.checks.length} · failing ${failed}`);
      }
      return results;
    },
    gateSummary: async () => results.reduce<Record<string, number>>((acc, result) => { acc[result.outcome] = (acc[result.outcome] ?? 0) + 1; return acc; }, {}),
    report: async () => {
      if (reportRan) return { reportPath, reportIssueUrl };
      reportRan = true;
      const report = buildMorningReport(await listLedgers(resolve(rootDir, options.config.ledgerDir)), await new RunLog(resolve(rootDir, options.config.logDir, runLogFileName(shiftId))).readAll(), { ...stageContext, spentUsd: crewDeps.spentUsd() });
      await mkdir(resolve(rootDir, 'reports'), { recursive: true });
      reportPath = resolve(rootDir, 'reports', `morning-${shiftId}.md`);
      const markdown = renderMorningReportMarkdown(report);
      await writeFile(reportPath, markdown, 'utf8');
      const created = await github.createReportIssue({ title: `Proofwatch Morning Report ${shiftId}`, body: markdown });
      reportIssueUrl = created.url;
      return { reportPath, reportIssueUrl };
    }
  };
  const runDurably = deps.runDurably ?? runShiftDurably;
  await runDurably(stages, { storePath: resolve(rootDir, '.proofwatch/omega-store'), shiftId });
  await atomicJsonWrite(shiftPath, { ...shift, endedAt: now().toISOString(), spentUsd: crewDeps.spentUsd() });
  return { shiftId, dryRun: false, ranked, results, reportPath, reportIssueUrl, spentUsd: crewDeps.spentUsd() };
}
