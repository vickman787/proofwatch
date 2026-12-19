import { describe, expect, it, vi } from 'vitest';
import { runRegressionRechecks, type RecheckDeps } from '../src/crew/recheck.js';
import { nextReportTimeMs } from '../src/shift/start.js';
import { newLedger, transition, withOutputs, type IssueLedger } from '../src/ledger/ledger.js';

const MINUTE = 60 * 1000;
const START = Date.parse('2026-12-19T00:00:00.000Z');

function prReady(issueNumber: number, branch?: string): IssueLedger {
  const gatePassed = transition(
    transition(
      transition(
        transition(
          transition(transition(transition(newLedger(issueNumber, `issue ${issueNumber}`), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'),
          'fix_verified_green'
        ),
        'gate_pending'
      ),
      'gate_passed'
    );
  const ready = transition(gatePassed, 'pr_ready');
  return branch === undefined ? ready : withOutputs(ready, { branch });
}

function fakeClock(startMs = START) {
  let current = startMs;
  const sleep = vi.fn(async (ms: number) => {
    current += ms;
  });
  return {
    now: (): number => current,
    sleep,
    at: (): number => current
  };
}

function makeDeps(overrides: Partial<RecheckDeps> & Pick<RecheckDeps, 'now' | 'sleep'>): RecheckDeps {
  return {
    runSuite: vi.fn(async () => ({ passed: true, output: '1 passed' })),
    worktreeFor: (ledger) => `/tmp/worktrees/issue-${ledger.issueNumber}`,
    log: vi.fn(async () => undefined),
    ...overrides
  };
}

describe('runRegressionRechecks', () => {
  it('does nothing when no ledger is pr_ready with a branch', async () => {
    const clock = fakeClock();
    const runSuite = vi.fn(async () => ({ passed: true, output: '' }));
    const deps = makeDeps({ now: clock.now, sleep: clock.sleep, runSuite });

    const result = await runRegressionRechecks([newLedger(1, 'queued'), prReady(2), prReady(3)], deps, { intervalMs: 45 * MINUTE, untilMs: START + 100 * MINUTE });

    expect(result).toEqual({ cycles: 0, checks: [] });
    expect(clock.sleep).not.toHaveBeenCalled();
    expect(runSuite).not.toHaveBeenCalled();
  });

  it('re-runs every ready branch suite once per interval until the deadline', async () => {
    const clock = fakeClock();
    const runSuite = vi.fn(async (cwd: string) => ({ passed: cwd.endsWith('issue-1'), output: cwd }));
    const log = vi.fn(async () => undefined);
    const deps = makeDeps({ now: clock.now, sleep: clock.sleep, runSuite, log });

    const result = await runRegressionRechecks([prReady(1, 'fix/1'), prReady(2, 'fix/2')], deps, {
      intervalMs: 45 * MINUTE,
      untilMs: START + 100 * MINUTE
    });

    expect(result.cycles).toBe(2);
    expect(result.checks).toHaveLength(4);
    expect(clock.sleep).toHaveBeenCalledTimes(2);
    expect(clock.sleep).toHaveBeenNthCalledWith(1, 45 * MINUTE);
    expect(clock.sleep).toHaveBeenNthCalledWith(2, 45 * MINUTE);
    expect(runSuite.mock.calls.map((call) => call[0])).toEqual([
      '/tmp/worktrees/issue-1',
      '/tmp/worktrees/issue-2',
      '/tmp/worktrees/issue-1',
      '/tmp/worktrees/issue-2'
    ]);
    expect(result.checks[0]).toEqual({ issueNumber: 1, passed: true, at: new Date(START + 45 * MINUTE).toISOString() });
    expect(result.checks[1]).toEqual({ issueNumber: 2, passed: false, at: new Date(START + 45 * MINUTE).toISOString() });
    expect(log).toHaveBeenCalledTimes(4);
    expect(log).toHaveBeenCalledWith({ actor: 'tests', issue: 2, event: 'regression_recheck', detail: { passed: false } });
  });

  it('records failures and thrown suites as failing checks and keeps looping', async () => {
    const clock = fakeClock();
    const runSuite = vi.fn(async (cwd: string) => {
      if (cwd.endsWith('issue-2')) throw new Error('worktree missing');
      return { passed: false, output: '1 failed' };
    });
    const deps = makeDeps({ now: clock.now, sleep: clock.sleep, runSuite });

    const result = await runRegressionRechecks([prReady(1, 'fix/1'), prReady(2, 'fix/2')], deps, {
      intervalMs: 45 * MINUTE,
      untilMs: START + 100 * MINUTE
    });

    expect(result.cycles).toBe(2);
    expect(result.checks).toHaveLength(4);
    expect(result.checks.every((check) => check.passed === false)).toBe(true);
    expect(runSuite).toHaveBeenCalledTimes(4);
  });

  it('stops after maxCycles even when time remains', async () => {
    const clock = fakeClock();
    const deps = makeDeps({ now: clock.now, sleep: clock.sleep });

    const result = await runRegressionRechecks([prReady(1, 'fix/1')], deps, {
      intervalMs: 45 * MINUTE,
      untilMs: START + 10 * 60 * MINUTE,
      maxCycles: 2
    });

    expect(result.cycles).toBe(2);
    expect(result.checks).toHaveLength(2);
    expect(clock.sleep).toHaveBeenCalledTimes(2);
    expect(clock.at()).toBe(START + 90 * MINUTE);
  });

  it('waits a full default interval of 45 minutes', async () => {
    const clock = fakeClock();
    const deps = makeDeps({ now: clock.now, sleep: clock.sleep });

    const result = await runRegressionRechecks([prReady(1, 'fix/1')], deps, { untilMs: START + 60 * MINUTE });

    expect(result.cycles).toBe(1);
    expect(clock.sleep).toHaveBeenCalledWith(45 * MINUTE);
  });
});

describe('nextReportTimeMs', () => {
  it('returns the same-day report time when it is still ahead', () => {
    const nowDate = new Date(2026, 4, 1, 5, 0, 0, 0);
    expect(nextReportTimeMs('06:00', nowDate)).toBe(new Date(2026, 4, 1, 6, 0, 0, 0).getTime());
  });

  it('rolls to the next day when the report time already passed', () => {
    const nowDate = new Date(2026, 4, 1, 23, 0, 0, 0);
    expect(nextReportTimeMs('06:00', nowDate)).toBe(new Date(2026, 4, 2, 6, 0, 0, 0).getTime());
  });

  it('caps the wait at twelve hours', () => {
    const nowDate = new Date(2026, 4, 1, 5, 0, 0, 0);
    expect(nextReportTimeMs('04:00', nowDate)).toBe(nowDate.getTime() + 12 * 60 * MINUTE);
  });

  it('rejects malformed times', () => {
    expect(() => nextReportTimeMs('6:00', new Date(2026, 4, 1, 5, 0, 0, 0))).toThrow('Invalid reportBy time: 6:00');
  });
});
