import { describe, expect, it, vi } from 'vitest';
import type { BugIssue } from '../src/tools/github.js';
import type { CrewDeps, TirionCallResult } from '../src/crew/types.js';
import { buildFixPrompt, buildReproPrompt, diffOutputs, parseApiChange, parseTestPath, processIssue } from '../src/crew/pipeline.js';
import { markNeedsHuman, newLedger, resetForRetry, transition, withOutputs, type IssueLedger } from '../src/ledger/ledger.js';

function issue(number: number, title = 'Bug title', body = 'This bug has enough detail to reproduce and fix.'): BugIssue {
  return {
    number,
    title,
    body,
    labels: ['bug'],
    url: `https://example.test/issues/${number}`,
    createdAt: '2026-12-19T00:00:00Z',
    comments: 0
  };
}

type CallLog = {
  tirion: Array<{ prompt: string; cwd: string; issue: number }>;
  tests: Array<{ cwd: string; testPath?: string }>;
  suite: string[];
  log: Array<{ actor: string; issue?: number; event: string; cp?: number; detail?: Record<string, unknown> }>;
  saves: IssueLedger[];
  pr: number;
  gate: number;
};

function makeDeps(script: {
  tirion: Array<TirionCallResult>;
  singleTests?: Array<{ passed: boolean; output: string }>;
  suites?: Array<{ passed: boolean; output: string }>;
  collectionErrors?: boolean[];
  gateStatuses?: Array<'OK' | 'WARN' | 'ERROR' | 'NONE'>;
  sonarIssues?: Array<Array<{ severity: string; rule: string; component: string; line?: number; message: string }>>;
  changedFiles?: string[][];
  loadLedger?: IssueLedger | null;
  spent?: number;
  diffStats?: Array<{ filesChanged: number; insertions: number; deletions: number }>;
}) {
  const calls: CallLog = { tirion: [], tests: [], suite: [], log: [], saves: [], pr: 0, gate: 0 };
  let spent = script.spent ?? 0;
  let saved: IssueLedger | null = script.loadLedger ?? null;
  let testIndex = 0;
  let suiteIndex = 0;
  let tirionIndex = 0;
  let gateIndex = 0;
  let sonarIndex = 0;
  let diffIndex = 0;
  return {
    deps: {
      tirion: async (prompt: string, cwd: string, bug: BugIssue) => {
        calls.tirion.push({ prompt, cwd, issue: bug.number });
        return script.tirion[tirionIndex++] ?? script.tirion.at(-1)!;
      },
      runSingleTest: async (cwd: string, testPath: string) => {
        calls.tests.push({ cwd, testPath });
        const current = script.singleTests?.[testIndex++] ?? { passed: false, output: '' };
        return { passed: current.passed, output: current.output, exitCode: current.passed ? 0 : 1, summary: { passed: current.passed ? 1 : 0, failed: current.passed ? 0 : 1, errors: 0, skipped: 0 }, durationMs: 1, timedOut: false };
      },
      runSuite: async (cwd: string) => {
        calls.suite.push(cwd);
        const current = script.suites?.[suiteIndex++] ?? { passed: true, output: 'suite ok' };
        return { passed: current.passed, output: current.output, exitCode: current.passed ? 0 : 1, summary: { passed: current.passed ? 1 : 0, failed: current.passed ? 0 : 1, errors: 0, skipped: 0 }, durationMs: 1, timedOut: false };
      },
      isCollectionError: () => Boolean(script.collectionErrors?.[Math.max(0, testIndex - 1)]),
      ensureWorktree: vi.fn(async () => '/work/tree'),
      changedFiles: async () => script.changedFiles?.[Math.max(0, tirionIndex - 1)] ?? [],
      commitAll: vi.fn(async () => `commit-${calls.pr + 1}`),
      pushBranch: vi.fn(async () => undefined),
      diffStats: vi.fn(async () => script.diffStats?.[diffIndex++] ?? { filesChanged: 2, insertions: 10, deletions: 3 }),
      findOrCreateDraftPr: vi.fn(async () => ({ number: ++calls.pr, url: `https://example.test/pr/${calls.pr}`, created: true })),
      pollGate: vi.fn(async () => ({ status: script.gateStatuses?.[gateIndex++] ?? 'OK', conditions: [] })),
      sonarIssues: vi.fn(async () => script.sonarIssues?.[Math.max(0, sonarIndex++)] ?? []),
      loadLedger: vi.fn(async () => saved),
      saveLedger: vi.fn(async (ledger: IssueLedger) => {
        saved = ledger;
        calls.saves.push(structuredClone(ledger));
      }),
      log: vi.fn(async (entry) => {
        calls.log.push(entry);
      }),
      spentUsd: () => spent,
      recordSpend: (usd: number) => {
        spent += usd;
      }
    },
    calls,
    getLedger: () => saved
  };
}

describe('pipeline helpers', () => {
  it('builds prompts and parses final text markers', () => {
    const repro = buildReproPrompt(issue(1, 'Crash on save', 'Body details'));
    expect(repro).toContain('Issue #1: Crash on save');
    expect(repro).toContain('TEST_PATH: <relative path>');
    const fix = buildFixPrompt(issue(2, 'Crash on save', 'Body details'), 'tests/test_bug.py', { sonarFindings: 'MAJOR r1 c:1 msg', previousFailure: 'still green' });
    expect(fix).toContain('API_CHANGE');
    for (const prompt of [repro, fix]) {
      expect(prompt).toContain('Do NOT run shell commands');
      expect(prompt).toContain('do NOT create venvs');
      expect(prompt).toContain('do NOT pip install');
      expect(prompt).toContain('do NOT run pytest');
      expect(prompt).toContain('Only read and edit files. Proofwatch runs the tests itself to verify.');
    }
    expect(parseTestPath('foo\nTEST_PATH: tests/test_bug.py\nbar')).toBe('tests/test_bug.py');
    expect(parseTestPath('nope')).toBeNull();
    expect(parseApiChange('x\nAPI_CHANGE: remove arg\ny')).toBe('remove arg');
    expect(parseApiChange('nope')).toBeNull();
  });
});

describe('processIssue', () => {
  it('covers the main pipeline transitions and resumes', async () => {
    const { deps, calls, getLedger } = makeDeps({
      tirion: [
        { ok: true, finalText: 'TEST_PATH: tests/test_bug.py', costUsd: 1 },
        { ok: true, finalText: 'TEST_PATH: tests/test_bug.py', costUsd: 1 },
        { ok: true, finalText: 'change one', costUsd: 1 },
        { ok: true, finalText: 'change two', costUsd: 1 },
        { ok: true, finalText: 'change three', costUsd: 1 },
        { ok: true, finalText: 'API_CHANGE: rename parameter', costUsd: 1 }
      ],
      singleTests: [
        { passed: false, output: 'F\nassertion\n' },
        { passed: false, output: '1 failed' },
        { passed: false, output: 'ERROR collecting test_bug.py' },
        { passed: false, output: 'F fix1' },
        { passed: false, output: 'F fix2' },
        { passed: true, output: '1 passed' },
        { passed: true, output: '1 passed' },
        { passed: false, output: 'F repro' }
      ],
      suites: [{ passed: true, output: 'suite ok' }],
      gateStatuses: ['ERROR', 'OK']
    });

    const result = await processIssue(deps as unknown as CrewDeps, issue(1, 'Happy path', 'A detailed bug report with steps.'), { spendCapUsd: 10 });
    expect(result.outcome).toBe('needs_human');
    expect(result.ledger.state).toBe('needs_human');
    expect(calls.pr).toBe(0);
    expect(calls.gate).toBe(0);
    expect(calls.saves.length).toBeGreaterThan(5);
    expect(getLedger()?.outputs).toMatchObject({ testPath: 'tests/test_bug.py' });
    expect(calls.log.length).toBe(0);
    expect(calls.tirion.at(1)?.prompt).toContain('Previous failure:');
    expect(calls.tirion.some((call) => call.prompt.includes('Previous failure:'))).toBe(true);
  });

  it('resumes from mid-states, captures sonar findings, and creates a PR', async () => {
    const ledger = withOutputs(transition(transition(transition(transition(transition(newLedger(13, 'Resume me'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'), 'fix_verified_green'), {
      testPath: 'tests/test_bug.py',
      failingOutput: 'still failing'
    });
    const { deps, calls } = makeDeps({
      tirion: [{ ok: true, finalText: 'fix text', costUsd: 0 }],
      singleTests: [{ passed: true, output: '1 passed' }],
      suites: [{ passed: true, output: 'suite ok' }],
      loadLedger: ledger,
      gateStatuses: ['ERROR'],
      sonarIssues: [[]]
    });

    const result = await processIssue(deps as unknown as CrewDeps, issue(13, 'Resume me'), { spendCapUsd: 10, maxFixAttempts: 3 });
    expect(result.outcome).toBe('pr_ready');
    expect(result.ledger.state).toBe('pr_ready');
    expect(calls.tirion).toHaveLength(1);
    expect(result.ledger.outputs.sonarFindings ?? '').toBe('');

    const prLedger = transition(transition(transition(transition(transition(newLedger(14, 'Gate pass'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'), 'fix_verified_green');
    const { deps: prDeps, calls: prCalls } = makeDeps({
      tirion: [
        { ok: true, finalText: 'fix text', costUsd: 0 }
      ],
      singleTests: [{ passed: true, output: '1 passed' }],
      suites: [{ passed: true, output: 'suite ok' }],
      loadLedger: withOutputs(transition(prLedger, 'gate_pending'), { testPath: 'tests/test_bug.py', sonarFindings: 'MAJOR r1 comp:3 bad smell' }),
      gateStatuses: ['OK']
    });
    const prResult = await processIssue(prDeps as unknown as CrewDeps, issue(14, 'Gate pass'), { spendCapUsd: 10 });
    expect(prResult.outcome).toBe('pr_ready');
    expect(prCalls.tirion).toHaveLength(0);
  });

  it('records the tirion error and still runs its own test when a fix call fails', async () => {
    const { deps, calls } = makeDeps({
      tirion: [
        { ok: true, finalText: 'TEST_PATH: tests/test_bug.py' },
        { ok: false, finalText: '', error: 'boom' }
      ],
      singleTests: [
        { passed: false, output: 'F repro' }
      ],
      changedFiles: [['tests/test_bug.py']]
    });

    const result = await processIssue(deps as unknown as CrewDeps, issue(15, 'Costless'), { spendCapUsd: 10, maxReproAttempts: 1, maxFixAttempts: 1 });
    expect(result.outcome).toBe('needs_human');
    expect(result.ledger.outputs.testPath).toBe('tests/test_bug.py');
    expect(result.ledger.outputs.failingOutput ?? '').toContain('boom');
    expect(calls.tirion).toHaveLength(2);
    expect(calls.tests).toHaveLength(2);
  });

  it('marks api change and spends until cap in fix stage', async () => {
    const { deps } = makeDeps({
      tirion: [
        { ok: true, finalText: 'TEST_PATH: tests/test_bug.py', costUsd: 0 },
        { ok: true, finalText: 'API_CHANGE: rename parameter', costUsd: 0 }
      ],
      singleTests: [
        { passed: false, output: 'F repro' }
      ]
    });
    const result = await processIssue(deps as unknown as CrewDeps, issue(16, 'Cap'), { spendCapUsd: 10 });
    expect(result.outcome).toBe('needs_human');
    expect(result.ledger.needsHumanReason).toBe('api_change: rename parameter');
  });

  it('repro failure then fix retries exhaust tries', async () => {
    const { deps, calls } = makeDeps({
      tirion: [
        { ok: true, finalText: 'TEST_PATH: tests/test_bug.py', costUsd: 1 },
        { ok: true, finalText: 'TEST_PATH: tests/test_bug.py', costUsd: 1 }
      ],
      singleTests: [
        { passed: false, output: '1 failed' },
        { passed: false, output: '1 failed' }
      ]
    });
    const result = await processIssue(deps as unknown as CrewDeps, issue(2), { spendCapUsd: 10, maxReproAttempts: 2 });
    expect(result.outcome).toBe('needs_human');
    expect(result.ledger.outputs.questionDraft ?? '').toBe('');
    expect(calls.tirion).toHaveLength(4);
  });

  it('collection error retries until failing test is verified', async () => {
    const { deps, calls } = makeDeps({
      tirion: [
        { ok: true, finalText: 'TEST_PATH: tests/test_bug.py', costUsd: 1 },
        { ok: true, finalText: 'TEST_PATH: tests/test_bug.py', costUsd: 1 }
      ],
      singleTests: [
        { passed: false, output: 'ERROR collecting test_bug.py' },
        { passed: false, output: 'F\nassertion failed\n' }
      ],
      collectionErrors: [true, false]
    });
    const result = await processIssue(deps as unknown as CrewDeps, issue(3), { spendCapUsd: 10 });
    expect(result.ledger.state).toBe('needs_human');
    expect(calls.saves.some((ledger) => (ledger.outputs.failingOutput ?? '').includes('ERROR collecting'))).toBe(true);
    const verified = calls.saves.find((ledger) => ledger.state === 'repro_verified_failing');
    expect(verified?.outputs.testPath).toBe('tests/test_bug.py');
    expect(verified?.outputs.failingOutput ?? '').toContain('assertion failed');
    expect(calls.tests).toHaveLength(5);
  });

  it('fix retries then succeeds and reaches pr_ready', async () => {
    const { deps, calls } = makeDeps({
      tirion: [
        { ok: true, finalText: 'TEST_PATH: tests/test_bug.py', costUsd: 1 },
        { ok: true, finalText: 'change one', costUsd: 1 },
        { ok: true, finalText: 'change two', costUsd: 1 },
        { ok: true, finalText: 'change three', costUsd: 1 }
      ],
      singleTests: [
        { passed: false, output: 'F repro' },
        { passed: false, output: 'F fix1' },
        { passed: false, output: 'F fix2' },
        { passed: true, output: '1 passed' },
        { passed: true, output: '1 passed' }
      ],
      suites: [{ passed: true, output: 'suite ok' }],
      gateStatuses: ['OK']
    });
    const result = await processIssue(deps as unknown as CrewDeps, issue(4), { spendCapUsd: 10 });
    expect(result.outcome).toBe('pr_ready');
    expect(result.ledger.attempts.fix).toBe(3);
    expect(calls.tirion).toHaveLength(4);
  });

  it('exhausts fix attempts and marks needs human', async () => {
    const { deps } = makeDeps({
      tirion: [
        { ok: true, finalText: 'TEST_PATH: tests/test_bug.py', costUsd: 1 },
        { ok: true, finalText: 'first fix', costUsd: 1 },
        { ok: true, finalText: 'second fix', costUsd: 1 },
        { ok: true, finalText: 'third fix', costUsd: 1 }
      ],
      singleTests: [
        { passed: false, output: 'F repro' },
        { passed: false, output: 'F fix1' },
        { passed: false, output: 'F fix2' },
        { passed: false, output: 'F fix3' }
      ]
    });
    const result = await processIssue(deps as unknown as CrewDeps, issue(5), { spendCapUsd: 10 });
    expect(result.outcome).toBe('needs_human');
    expect(result.ledger.needsHumanReason).toBe('tries_exhausted');
  });

  it('API change reply becomes needs human without PR', async () => {
    const { deps, calls } = makeDeps({
      tirion: [
        { ok: true, finalText: 'TEST_PATH: tests/test_bug.py', costUsd: 1 },
        { ok: true, finalText: 'API_CHANGE: rename parameter', costUsd: 1 }
      ],
      singleTests: [
        { passed: false, output: 'F repro' }
      ]
    });
    const result = await processIssue(deps as unknown as CrewDeps, issue(6), { spendCapUsd: 10 });
    expect(result.outcome).toBe('needs_human');
    expect(result.ledger.needsHumanReason).toBe('api_change: rename parameter');
    expect(calls.pr).toBe(0);
  });

  it('gate error with exhausted attempts becomes gate_failed_3x', async () => {
    const ledger = withOutputs(transition(transition(transition(transition(newLedger(8, 'Gate'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'), { testPath: 'tests/test_bug.py' });
    const { deps } = makeDeps({
      tirion: [{ ok: true, finalText: 'fix next', costUsd: 1 }],
      singleTests: [{ passed: true, output: '1 passed' }],
      loadLedger: ledger,
      gateStatuses: ['ERROR'],
      sonarIssues: [[{ severity: 'MAJOR', rule: 'r1', component: 'comp', line: 3, message: 'bad smell' }]]
    });
    const result = await processIssue(deps as unknown as CrewDeps, issue(8), { spendCapUsd: 10, maxFixAttempts: 3 });
    expect(result.outcome).toBe('needs_human');
    expect(result.ledger.needsHumanReason).toBe('gate_failed_3x');
  });

  it('spend cap stops the pipeline before tirion calls', async () => {
    const { deps, calls } = makeDeps({ tirion: [], singleTests: [], spent: 10 });
    const result = await processIssue(deps as unknown as CrewDeps, issue(9), { spendCapUsd: 10 });
    expect(result.outcome).toBe('needs_human');
    expect(result.ledger.needsHumanReason).toBe('spend_cap_exceeded');
    expect(calls.tirion).toHaveLength(0);
  });

  it('resumes from fix_verified_green and terminal ledgers are skipped', async () => {
    const ready = transition(transition(transition(transition(transition(transition(transition(newLedger(10, 'Resume'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'), 'fix_verified_green'), 'gate_pending'), 'gate_passed');
    const { deps, calls } = makeDeps({ tirion: [], singleTests: [], loadLedger: ready });
    const result = await processIssue(deps as unknown as CrewDeps, issue(10), { spendCapUsd: 10 });
    expect(result.outcome).toBe('pr_ready');
    expect(calls.tirion).toHaveLength(0);

    const terminal = transition(ready, 'pr_ready');
    const { deps: terminalDeps, calls: terminalCalls } = makeDeps({ tirion: [], singleTests: [], loadLedger: terminal });
    const skipped = await processIssue(terminalDeps as unknown as CrewDeps, issue(11), { spendCapUsd: 10 });
    expect(skipped.outcome).toBe('skipped_terminal');
    expect(terminalCalls.tirion).toHaveLength(0);
  });

  it('retries without verifying when a failed call produced no test file', async () => {
    const { deps, calls } = makeDeps({
      tirion: [{ ok: false, finalText: 'I need to run pytest first', error: 'shell command blocked by permission mode', costUsd: 0 }],
      singleTests: [],
      changedFiles: [[]],
      loadLedger: newLedger(12, 'Loop')
    });
    const result = await processIssue(deps as unknown as CrewDeps, issue(12), { spendCapUsd: 10, maxReproAttempts: 2 });
    expect(result.outcome).toBe('not_reproducible');
    expect(result.ledger.state).toBe('not_reproducible');
    expect(result.ledger.attempts.repro).toBe(2);
    expect(result.ledger.outputs.questionDraft ?? '').toContain('issue #12');
    expect(result.ledger.outputs.failingOutput ?? '').toContain('shell command blocked by permission mode');
    expect(calls.tirion).toHaveLength(2);
    expect(calls.tests).toHaveLength(0);
    expect(calls.suite).toHaveLength(0);
    expect(calls.saves.some((ledger) => ledger.state === 'repro_verified_failing' || ledger.state === 'fix_writing')).toBe(false);
  });

  it('verifies a failing repro even when the tirion call reports failure', async () => {
    const { deps, calls } = makeDeps({
      tirion: [
        { ok: false, finalText: 'Wrote the test.\nTEST_PATH: tests/test_bug.py', error: 'permission mode blocked shell command', costUsd: 1 },
        { ok: false, finalText: 'Edited src/mod.py', error: 'permission mode blocked shell command', costUsd: 1 }
      ],
      singleTests: [
        { passed: false, output: 'F\nassertion failed: crash on save' },
        { passed: false, output: 'F still failing' }
      ]
    });
    const result = await processIssue(deps as unknown as CrewDeps, issue(17, 'Blocked shell'), { spendCapUsd: 10, maxReproAttempts: 2, maxFixAttempts: 1 });
    const verified = calls.saves.find((ledger) => ledger.state === 'repro_verified_failing');
    expect(verified?.outputs.testPath).toBe('tests/test_bug.py');
    expect(verified?.outputs.failingOutput ?? '').toContain('assertion failed: crash on save');
    expect(verified?.outputs.failingOutput ?? '').toContain('tirion error: permission mode blocked shell command');
    expect(calls.tests[0]?.testPath).toBe('tests/test_bug.py');
    expect(result.ledger.state).toBe('needs_human');
    expect(result.ledger.needsHumanReason).toBe('tries_exhausted');
  });

  it('reaches fix_verified_green when the fix call reports failure but the suite is green', async () => {
    const { deps, calls } = makeDeps({
      tirion: [
        { ok: false, finalText: 'wrote the repro test', error: 'permission mode blocked shell command', costUsd: 1 },
        { ok: false, finalText: 'applied the fix', error: 'permission mode blocked shell command', costUsd: 1 }
      ],
      changedFiles: [['tests/test_bug.py'], ['src/mod.py']],
      singleTests: [
        { passed: false, output: 'F\nassertion failed' },
        { passed: true, output: '1 passed' }
      ],
      suites: [{ passed: true, output: '12 passed' }],
      gateStatuses: ['OK']
    });
    const result = await processIssue(deps as unknown as CrewDeps, issue(18, 'Blocked shell fix'), { spendCapUsd: 10 });
    expect(result.outcome).toBe('pr_ready');
    expect(result.ledger.state).toBe('pr_ready');
    expect(result.ledger.history.some((step) => step.state === 'fix_verified_green')).toBe(true);
    expect(calls.tests).toHaveLength(2);
    expect(calls.suite).toHaveLength(1);
    expect(result.ledger.outputs.passingOutput ?? '').toContain('12 passed');
  });

  it('treats a repro test that passes without a fix as not reproducible', async () => {
    const { deps, calls } = makeDeps({
      tirion: [{ ok: true, finalText: 'TEST_PATH: tests/test_bug.py', costUsd: 1 }],
      singleTests: [{ passed: true, output: '1 passed' }]
    });
    const result = await processIssue(deps as unknown as CrewDeps, issue(19, 'Passing repro'), { spendCapUsd: 10 });
    expect(result.outcome).toBe('not_reproducible');
    expect(result.ledger.state).toBe('not_reproducible');
    expect(result.ledger.outputs.failingOutput ?? '').toContain('test passed without fix');
    expect(result.ledger.outputs.questionDraft ?? '').toContain('issue #19');
    expect(calls.tirion).toHaveLength(1);
    expect(calls.tests).toHaveLength(1);
  });

  it('retries a needs_human ledger from fix_verified_green when a fix was verified', async () => {
    const verified = withOutputs(
      transition(transition(transition(transition(newLedger(20, 'Retry me'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'),
      { testPath: 'tests/test_bug.py', passingOutput: '12 passed' }
    );
    const ledger = markNeedsHuman({ ...verified, attempts: { repro: 2, fix: 3, gate: 1 } }, 'gate_failed_3x');
    const { deps, calls } = makeDeps({ tirion: [], singleTests: [], loadLedger: ledger, gateStatuses: ['OK'] });

    const result = await processIssue(deps as unknown as CrewDeps, issue(20, 'Retry me'), { spendCapUsd: 10, retry: true });

    expect(result.outcome).toBe('pr_ready');
    const reopened = calls.saves.find((saved) => saved.history.at(-1)?.step === 'retry');
    expect(reopened?.state).toBe('fix_verified_green');
    expect(reopened?.attempts).toEqual({ repro: 2, fix: 0, gate: 1 });
    expect(reopened?.needsHumanReason).toBeUndefined();
    expect(reopened?.history.at(-1)).toMatchObject({
      checkpoint: ledger.checkpoint + 1,
      step: 'retry',
      state: 'fix_verified_green',
      attempt: 0,
      detail: { retry: true, from: 'needs_human', to: 'fix_verified_green', reason: 'gate_failed_3x' }
    });
    expect(calls.tirion).toHaveLength(0);
  });

  it('retries a needs_human ledger from queued when no verified fix exists', async () => {
    const base = withOutputs(transition(transition(newLedger(21, 'Retry from queue'), 'triaged'), 'repro_writing'), { testPath: 'tests/test_bug.py' });
    const ledger = markNeedsHuman({ ...base, attempts: { repro: 0, fix: 2, gate: 0 } }, 'tries_exhausted');
    const { deps, calls } = makeDeps({
      tirion: [{ ok: true, finalText: 'TEST_PATH: tests/test_bug.py', costUsd: 0 }],
      singleTests: [{ passed: false, output: 'F still failing' }],
      loadLedger: ledger
    });

    const result = await processIssue(deps as unknown as CrewDeps, issue(21, 'Retry from queue'), { spendCapUsd: 10, retry: true, maxFixAttempts: 1 });

    const reopened = calls.saves.find((saved) => saved.history.at(-1)?.step === 'retry');
    expect(reopened?.state).toBe('queued');
    expect(reopened?.attempts.fix).toBe(0);
    expect(reopened?.history.at(-1)?.detail).toEqual({ retry: true, from: 'needs_human', to: 'queued', reason: 'tries_exhausted' });
    expect(calls.saves.some((saved) => saved.state === 'triaged')).toBe(true);
    expect(calls.tirion).toHaveLength(2);
    expect(result.outcome).toBe('needs_human');
  });

  it('skips a needs_human ledger untouched without retry', async () => {
    const ledger = markNeedsHuman(transition(newLedger(22, 'No retry'), 'triaged'), 'tries_exhausted');
    const { deps, calls } = makeDeps({ tirion: [], singleTests: [], loadLedger: ledger });

    const result = await processIssue(deps as unknown as CrewDeps, issue(22, 'No retry'), { spendCapUsd: 10 });

    expect(result.outcome).toBe('skipped_terminal');
    expect(result.ledger.state).toBe('needs_human');
    expect(result.ledger.checkpoint).toBe(ledger.checkpoint);
    expect(calls.saves.every((saved) => saved.history.every((entry) => entry.step !== 'retry'))).toBe(true);
    expect(calls.tirion).toHaveLength(0);
  });
});

describe('resetForRetry', () => {
  it('refuses a ledger that is not needs_human', () => {
    expect(() => resetForRetry(transition(newLedger(23, 'Fresh'), 'triaged'))).toThrow('Cannot retry issue 23 from triaged');
  });
});
