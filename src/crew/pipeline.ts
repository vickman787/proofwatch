import type { BugIssue } from '../tools/github.js';
import type { DiffStats } from '../tools/git.js';
import { branchNameForIssue } from '../tools/git.js';
import type { CrewDeps, PipelineConfig, PipelineResult, TirionCallResult } from './types.js';
import { isTerminal, loadLedger, markNeedsHuman, newLedger, recordAttempt, resetForRetry, transition, withOutputs, type IssueLedger } from '../ledger/ledger.js';

const DEFAULT_MAX_REPRO_ATTEMPTS = 2;
const DEFAULT_MAX_FIX_ATTEMPTS = 3;
const OUTPUT_LIMIT = 4000;
const NO_SHELL_RULE =
  'Do NOT run shell commands, do NOT create venvs, do NOT pip install, do NOT run pytest. Only read and edit files. Proofwatch runs the tests itself to verify.';

function tail(value: string, limit = OUTPUT_LIMIT): string {
  return value.length <= limit ? value : value.slice(-limit);
}

function truncateOutputs(ledger: IssueLedger): IssueLedger {
  const outputs: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(ledger.outputs)) {
    if (value === undefined) continue;
    outputs[key] = typeof value === 'string' ? tail(value) : value;
  }
  return { ...ledger, outputs: outputs as IssueLedger['outputs'] };
}

function saveCappedLedger(ledger: IssueLedger, deps: CrewDeps): Promise<void> {
  return deps.saveLedger(truncateOutputs(ledger));
}

function firstTestPath(files: string[]): string | undefined {
  return files.find((file) => /(^|\/)test_[^/]*\.py$|_test\.py$/.test(file));
}

function tirionNote(result: TirionCallResult): string | null {
  if (result.ok) return null;
  const detail = (result.error ?? result.finalText ?? '').trim();
  return `tirion error: ${detail || 'tirion call failed'}`;
}

function failureText(result: TirionCallResult, fallback: string): string {
  const note = tirionNote(result);
  return note ? `${fallback}\n\n${note}` : fallback;
}

function failureOutput(testOutput: string, result: TirionCallResult, fallback: string): string {
  const detail = testOutput.trim();
  return failureText(result, detail || fallback);
}

export interface DiffOutputs {
  filesChanged?: number;
  insertions?: number;
  deletions?: number;
}

/**
 * The diff numbers a fixed issue records. A measurement of all zeros after a commit usually means the
 * diff was taken against the wrong base, so a recorded non-zero diff is preserved instead of being
 * overwritten with zeros; with nothing recorded, the fresh measurement wins either way.
 */
export function diffOutputs(existing: DiffOutputs, measured: DiffStats): DiffOutputs {
  const hasMeasured = measured.filesChanged > 0 || measured.insertions > 0 || measured.deletions > 0;
  const hasRecorded = [existing.filesChanged, existing.insertions, existing.deletions]
    .some((value) => typeof value === 'number' && value > 0);
  if (hasMeasured || !hasRecorded) {
    return { filesChanged: measured.filesChanged, insertions: measured.insertions, deletions: measured.deletions };
  }
  return { filesChanged: existing.filesChanged, insertions: existing.insertions, deletions: existing.deletions };
}

function questionDraft(issue: BugIssue): string {
  return [
    `Could you share more details for issue #${issue.number}: ${issue.title}?`,
    '',
    issue.body.trim(),
    '',
    'Please include your Python version, relevant config, and a minimal reproduction example.'
  ].join('\n');
}

export function buildReproPrompt(issue: BugIssue, previousFailure?: string): string {
  return [
    `Write ONLY a pytest test that fails because of this bug. Do not change library code. Follow the repository's test conventions. End your final reply with a line exactly: TEST_PATH: <relative path>.`,
    NO_SHELL_RULE,
    '',
    `Issue #${issue.number}: ${issue.title}`,
    issue.body.trim(),
    previousFailure ? `Previous attempt did not reproduce the bug because:\n${previousFailure}` : null,
    '',
    'Remember: write only the test, no library changes.'
  ].filter((part): part is string => part !== null).join('\n');
}

export function buildFixPrompt(issue: BugIssue, testPath: string, context?: { sonarFindings?: string; previousFailure?: string }): string {
  return [
    `Make the smallest fix so the named test passes. Do not edit the test. Do not change public API signatures. If a public API change is unavoidable, make NO change and reply with a line exactly: API_CHANGE: <reason>.`,
    NO_SHELL_RULE,
    '',
    `Issue #${issue.number}: ${issue.title}`,
    issue.body.trim(),
    `Test path: ${testPath}`,
    context?.sonarFindings ? `Sonar findings:\n${context.sonarFindings}` : null,
    context?.previousFailure ? `Previous failure:\n${context.previousFailure}` : null,
    '',
    'Use the smallest safe fix.'
  ].filter((part): part is string => part !== null).join('\n');
}

export function parseTestPath(finalText: string): string | null {
  let value: string | null = null;
  for (const line of finalText.split(/\r?\n/)) {
    const trimmed = line.trimStart();
    if (!trimmed.startsWith('TEST_PATH:')) continue;
    const next = trimmed.slice('TEST_PATH:'.length).trim();
    value = next || null;
  }
  return value;
}

export function parseApiChange(finalText: string): string | null {
  let value: string | null = null;
  for (const line of finalText.split(/\r?\n/)) {
    const trimmed = line.trimStart();
    if (!trimmed.startsWith('API_CHANGE:')) continue;
    const next = trimmed.slice('API_CHANGE:'.length).trim();
    value = next || null;
  }
  return value;
}

async function persist(deps: CrewDeps, ledger: IssueLedger): Promise<IssueLedger> {
  await deps.saveLedger(truncateOutputs(ledger));
  return ledger;
}

export async function processIssue(deps: CrewDeps, issue: BugIssue, config: PipelineConfig): Promise<PipelineResult> {
  let ledger = (await deps.loadLedger(issue.number)) ?? newLedger(issue.number, issue.title);
  await persist(deps, ledger);

  // --retry reopens a needs_human issue instead of skipping it: a verified fix resumes at
  // fix_verified_green, anything else starts over. Without it a terminal ledger is left alone.
  if (config.retry && ledger.state === 'needs_human') {
    ledger = resetForRetry(ledger);
    await persist(deps, ledger);
  }

  if (isTerminal(ledger.state)) {
    await deps.log({ actor: 'omega', issue: issue.number, event: 'skip_terminal', cp: ledger.checkpoint, detail: { state: ledger.state } });
    return { ledger, outcome: 'skipped_terminal' };
  }

  const branch = ledger.outputs.branch ?? branchNameForIssue(issue.number, issue.title);
  if (ledger.outputs.branch !== branch) {
    ledger = withOutputs(ledger, { branch });
    await persist(deps, ledger);
  }
  const worktree = await deps.ensureWorktree(issue, branch);
  const maxRepro = config.maxReproAttempts ?? DEFAULT_MAX_REPRO_ATTEMPTS;
  const maxFix = config.maxFixAttempts ?? DEFAULT_MAX_FIX_ATTEMPTS;
  let iterations = 0;

  while (!isTerminal(ledger.state)) {
    if (++iterations > 50) {
      ledger = markNeedsHuman(ledger, 'pipeline_loop_guard');
      await persist(deps, ledger);
      return { ledger, outcome: 'needs_human' };
    }

    switch (ledger.state) {
      case 'queued':
        ledger = transition(ledger, 'triaged');
        await persist(deps, ledger);
        break;
      case 'triaged':
        ledger = transition(ledger, 'repro_writing');
        await persist(deps, ledger);
        break;
      case 'repro_writing': {
        if (ledger.attempts.repro >= maxRepro) {
          ledger = withOutputs(ledger, { questionDraft: questionDraft(issue) });
          await persist(deps, ledger);
          ledger = transition(ledger, 'not_reproducible');
          await persist(deps, ledger);
          return { ledger, outcome: 'not_reproducible' };
        }
        if (deps.spentUsd() >= config.spendCapUsd) {
          ledger = markNeedsHuman(ledger, 'spend_cap_exceeded');
          await persist(deps, ledger);
          return { ledger, outcome: 'needs_human' };
        }
        ledger = recordAttempt(ledger, 'repro');
        await persist(deps, ledger);
        const previousFailure = ledger.outputs.failingOutput;
        const result = await deps.tirion(buildReproPrompt(issue, previousFailure), worktree, issue);
        if (result.costUsd != null) deps.recordSpend(result.costUsd);
        const testPath = parseTestPath(result.finalText) ?? firstTestPath(await deps.changedFiles(worktree));
        // A blocked shell command makes the call report ok=false even when the test was written, so the
        // verdict comes from running the test ourselves, never from the call result alone.
        if (!testPath) {
          ledger = withOutputs(ledger, { failingOutput: tail(failureText(result, 'no test path produced')) });
          await persist(deps, ledger);
          break;
        }
        const run = await deps.runSingleTest(worktree, testPath);
        if (deps.isCollectionError(run)) {
          ledger = withOutputs(ledger, { testPath, failingOutput: tail(failureOutput(run.output, result, 'collection error')) });
          await persist(deps, ledger);
          break;
        }
        if (run.passed) {
          // A test that passes before any fix proves nothing, so the issue is not reproducible here.
          ledger = withOutputs(ledger, { testPath, failingOutput: `test passed without fix: ${tail(run.output)}`, questionDraft: questionDraft(issue) });
          await persist(deps, ledger);
          ledger = transition(ledger, 'not_reproducible');
          await persist(deps, ledger);
          return { ledger, outcome: 'not_reproducible' };
        }
        ledger = withOutputs(ledger, { testPath, failingOutput: tail(failureOutput(run.output, result, 'test failed')) });
        await persist(deps, ledger);
        ledger = transition(ledger, 'repro_verified_failing');
        await persist(deps, ledger);
        break;
      }
      case 'repro_verified_failing':
        ledger = transition(ledger, 'fix_writing');
        await persist(deps, ledger);
        break;
      case 'fix_writing': {
        if (ledger.attempts.fix >= maxFix) {
          ledger = markNeedsHuman(ledger, ledger.outputs.sonarFindings ? 'gate_failed_3x' : 'tries_exhausted');
          await persist(deps, ledger);
          return { ledger, outcome: 'needs_human' };
        }
        if (deps.spentUsd() >= config.spendCapUsd) {
          ledger = markNeedsHuman(ledger, 'spend_cap_exceeded');
          await persist(deps, ledger);
          return { ledger, outcome: 'needs_human' };
        }
        ledger = recordAttempt(ledger, 'fix');
        await persist(deps, ledger);
        const testPath = ledger.outputs.testPath ?? firstTestPath(await deps.changedFiles(worktree));
        const result = await deps.tirion(buildFixPrompt(issue, testPath ?? '', { sonarFindings: ledger.outputs.sonarFindings, previousFailure: ledger.outputs.failingOutput }), worktree, issue);
        deps.recordSpend(result.costUsd ?? 0);
        const apiChange = parseApiChange(result.finalText);
        if (apiChange) {
          ledger = markNeedsHuman(ledger, `api_change: ${apiChange}`);
          await persist(deps, ledger);
          return { ledger, outcome: 'needs_human' };
        }
        // Never trust ok=false to mean the edit failed: a blocked shell command reports ok=false after
        // writing the fix, so verification is always decided by the tests we run here.
        if (!testPath) {
          ledger = withOutputs(ledger, { failingOutput: tail(failureText(result, 'no test path produced')) });
          await persist(deps, ledger);
          break;
        }
        const single = await deps.runSingleTest(worktree, testPath);
        if (!single.passed) {
          ledger = withOutputs(ledger, { testPath, failingOutput: tail(failureOutput(single.output, result, 'single test failed')) });
          await persist(deps, ledger);
          break;
        }
        const suite = await deps.runSuite(worktree);
        if (!suite.passed) {
          ledger = withOutputs(ledger, { testPath, failingOutput: tail(`suite broken: ${failureOutput(suite.output, result, 'suite failed')}`) });
          await persist(deps, ledger);
          break;
        }
        ledger = withOutputs(ledger, { testPath, passingOutput: tail(suite.output), sonarFindings: undefined });
        await persist(deps, ledger);
        ledger = transition(ledger, 'fix_verified_green');
        await persist(deps, ledger);
        break;
      }
      case 'fix_verified_green': {
        const commitHash = await deps.commitAll(worktree, `proofwatch: fix #${issue.number} ${issue.title}`);
        const stats = await deps.diffStats(worktree);
        ledger = withOutputs(ledger, { ...diffOutputs(ledger.outputs, stats), diffHash: commitHash ?? ledger.outputs.diffHash });
        await persist(deps, ledger);
        await deps.pushBranch(worktree, branch);
        const pr = await deps.findOrCreateDraftPr({ branch, title: `[Proofwatch] Fix #${issue.number}: ${issue.title}`, body: `Proof summary for #${issue.number}\n\nTest: ${ledger.outputs.testPath ?? '—'}\nFailing output: ${ledger.outputs.failingOutput ?? '—'}\nPassing output: ${ledger.outputs.passingOutput ?? '—'}` });
        ledger = withOutputs(ledger, { prNumber: pr.number, prUrl: pr.url });
        await persist(deps, ledger);
        ledger = recordAttempt(ledger, 'gate');
        await persist(deps, ledger);
        ledger = transition(ledger, 'gate_pending');
        await persist(deps, ledger);
        break;
      }
      case 'gate_pending': {
        const gate = await deps.pollGate(ledger.outputs.prNumber ?? 0);
        ledger = withOutputs(ledger, { gateStatus: gate.status });
        await persist(deps, ledger);
        if (gate.status === 'OK' || gate.status === 'WARN') {
          ledger = transition(ledger, 'gate_passed');
          await persist(deps, ledger);
          break;
        }
        const issues = await deps.sonarIssues(ledger.outputs.prNumber ?? 0);
        const findings = issues.map((item) => `${item.severity} ${item.rule} ${item.component}:${item.line ?? ''} ${item.message}`.trim()).join('\n');
        ledger = withOutputs(ledger, { sonarFindings: findings });
        await persist(deps, ledger);
        if (ledger.attempts.fix >= maxFix) {
          ledger = markNeedsHuman(ledger, 'gate_failed_3x');
          await persist(deps, ledger);
          return { ledger, outcome: 'needs_human' };
        }
        ledger = transition(ledger, 'fix_writing');
        await persist(deps, ledger);
        break;
      }
      case 'gate_passed':
        ledger = transition(ledger, 'pr_ready');
        await persist(deps, ledger);
        return { ledger, outcome: 'pr_ready' };
      default:
        return { ledger, outcome: ledger.state === 'not_reproducible' ? 'not_reproducible' : 'needs_human' };
    }
  }

  return { ledger, outcome: ledger.state === 'not_reproducible' ? 'not_reproducible' : ledger.state === 'pr_ready' ? 'pr_ready' : 'needs_human' };
}
