import { describe, expect, it } from 'vitest';
import { buildMorningReport, renderMorningReportMarkdown } from '../src/crew/reporter.js';
import type { LogEntry } from '../src/ledger/log.js';
import { newLedger, transition, withOutputs, markNeedsHuman } from '../src/ledger/ledger.js';

function makeReadyLedger(issueNumber: number, title: string, outputs: Parameters<typeof withOutputs>[1]) {
  let ledger = newLedger(issueNumber, title);
  ledger = transition(ledger, 'triaged');
  ledger = transition(ledger, 'repro_writing');
  ledger = transition(ledger, 'repro_verified_failing');
  ledger = transition(ledger, 'fix_writing');
  ledger = transition(ledger, 'fix_verified_green');
  ledger = transition(ledger, 'gate_pending');
  ledger = transition(ledger, 'gate_passed');
  ledger = transition(ledger, 'pr_ready');
  return withOutputs(ledger, outputs);
}

function makeInProgressLedger(issueNumber: number, title: string, state: 'queued' | 'triaged' | 'repro_writing' | 'repro_verified_failing' | 'fix_writing' | 'fix_verified_green' | 'gate_pending') {
  let ledger = newLedger(issueNumber, title);
  if (state === 'triaged') return transition(ledger, 'triaged');
  if (state === 'repro_writing') return transition(transition(ledger, 'triaged'), 'repro_writing');
  if (state === 'repro_verified_failing') return transition(transition(transition(ledger, 'triaged'), 'repro_writing'), 'repro_verified_failing');
  if (state === 'fix_writing') return transition(transition(transition(transition(ledger, 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing');
  if (state === 'fix_verified_green') return transition(transition(transition(transition(transition(ledger, 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'), 'fix_verified_green');
  if (state === 'gate_pending') return transition(transition(transition(transition(transition(transition(ledger, 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'), 'fix_verified_green'), 'gate_pending');
  return ledger;
}

function makeNotReproLedger(issueNumber: number, title: string, questionDraft?: string) {
  const base = transition(transition(newLedger(issueNumber, title), 'triaged'), 'repro_writing');
  return questionDraft === undefined ? transition(base, 'not_reproducible') : withOutputs(transition(base, 'not_reproducible'), { questionDraft });
}

function makeNeedsHumanLedger(issueNumber: number, title: string, reason: string, questionDraft?: string) {
  const base = markNeedsHuman(newLedger(issueNumber, title), reason);
  return questionDraft === undefined ? base : withOutputs(base, { questionDraft });
}

function buildManyReadyLedgers(count: number) {
  return Array.from({ length: count }, (_, index) =>
    makeReadyLedger(index + 1, `Pipe | title ${index + 1}`, {
      failingOutput: 'boom',
      passingOutput: 'ok',
      gateStatus: 'passed',
      prUrl: `https://example.test/pr/${index + 1}`,
      prNumber: index + 10,
      testPath: `tests/issue-${index + 1}.test.ts`,
      filesChanged: index === 0 ? 0 : undefined,
      insertions: index === 1 ? 0 : undefined,
      deletions: index === 2 ? 0 : undefined
    })
  );
}

function makeInProgressFromCheckpoint(issueNumber: number, title: string, checkpoint: number) {
  let ledger = newLedger(issueNumber, title);
  if (checkpoint >= 1) ledger = transition(ledger, 'triaged');
  if (checkpoint >= 2) ledger = transition(ledger, 'repro_writing');
  if (checkpoint >= 3) ledger = transition(ledger, 'repro_verified_failing');
  if (checkpoint >= 4) ledger = transition(ledger, 'fix_writing');
  if (checkpoint >= 5) ledger = transition(ledger, 'fix_verified_green');
  if (checkpoint >= 6) ledger = transition(ledger, 'gate_pending');
  return ledger;
}

describe('buildMorningReport', () => {
  it('covers pr_ready evidence and diff summary permutations', () => {
    const cases: Array<{ outputs: Parameters<typeof makeReadyLedger>[2]; expectedEvidence: string[] }> = [
      { outputs: { failingOutput: 'boom' }, expectedEvidence: ['failed before fix'] },
      { outputs: { passingOutput: 'ok' }, expectedEvidence: ['passes after fix'] },
      { outputs: { gateStatus: 'passed' }, expectedEvidence: ['gate status: passed'] },
      { outputs: { filesChanged: 1 }, expectedEvidence: ['diff: 1 file changed'] },
      { outputs: { insertions: 4 }, expectedEvidence: ['diff: 4 insertions'] },
      { outputs: { deletions: 2 }, expectedEvidence: ['diff: 2 deletions'] },
      { outputs: {}, expectedEvidence: [] }
    ];

    for (const [index, testCase] of cases.entries()) {
      const ledger = makeReadyLedger(index + 1, `ready ${index + 1}`, testCase.outputs);
      const report = buildMorningReport([ledger], [], {});
      expect(report.readyToMerge).toHaveLength(1);
      expect(report.readyToMerge[0].diff).toEqual(
        testCase.outputs.filesChanged !== undefined || testCase.outputs.insertions !== undefined || testCase.outputs.deletions !== undefined
          ? {
              ...(testCase.outputs.filesChanged !== undefined ? { filesChanged: testCase.outputs.filesChanged } : {}),
              ...(testCase.outputs.insertions !== undefined ? { insertions: testCase.outputs.insertions } : {}),
              ...(testCase.outputs.deletions !== undefined ? { deletions: testCase.outputs.deletions } : {})
            }
          : {}
      );
      expect(report.readyToMerge[0].evidence).toEqual(testCase.expectedEvidence);
      const markdown = renderMorningReportMarkdown(report);
      expect(markdown).toContain(testCase.outputs.failingOutput ? '- [x] Test failed before the fix' : '- [ ] Test failed before the fix not recorded');
      expect(markdown).toContain(testCase.outputs.passingOutput ? '- [x] Passes after fix' : '- [ ] Passes after fix not recorded');
      expect(markdown).toContain(testCase.outputs.gateStatus ? '- [x] Gate status recorded' : '- [ ] Gate status not recorded');
    }
  });

  it('covers headline combinations and empty totals', () => {
    expect(buildMorningReport([], [], {}).headline).toBe('No bugs were proven and fixed');
    expect(buildMorningReport([makeReadyLedger(1, 'ready', { failingOutput: 'boom' })], [], {}).headline).toBe('1 bug proven and fixed');
    expect(buildMorningReport([makeNeedsHumanLedger(2, 'needs', 'reason')], [], {}).headline).toBe('1 bug needs a human');
    expect(buildMorningReport([makeNotReproLedger(3, 'nr')], [], {}).headline).toBe('1 bug not reproducible');
    expect(buildMorningReport([makeInProgressLedger(4, 'ip', 'triaged')], [], {}).headline).toBe('1 bug still in progress');
    expect(buildMorningReport([makeReadyLedger(5, 'ready', { failingOutput: 'boom' }), makeNeedsHumanLedger(6, 'needs', 'reason')], [], {}).headline).toBe('1 bug proven and fixed, and 1 bug needs a human');
    expect(buildMorningReport([makeReadyLedger(7, 'ready', { failingOutput: 'boom' }), makeNeedsHumanLedger(8, 'needs', 'reason'), makeNotReproLedger(9, 'nr')], [], {}).headline).toBe('1 bug proven and fixed, 1 bug needs a human, and 1 bug not reproducible');
    expect(buildMorningReport([makeReadyLedger(10, 'ready', { failingOutput: 'boom' }), makeNeedsHumanLedger(11, 'needs', 'reason'), makeNotReproLedger(12, 'nr'), makeInProgressLedger(13, 'ip', 'gate_pending')], [], {}).headline).toBe('1 bug proven and fixed, 1 bug needs a human, 1 bug not reproducible, and 1 bug still in progress');
  });

  it('renders ready cards, empty cards, and timeline/spend sections', () => {
    const readyFull = makeReadyLedger(1, 'Pipe | title', {
      failingOutput: 'boom',
      passingOutput: 'ok',
      gateStatus: 'passed',
      prUrl: 'https://example.test/pr/1',
      prNumber: 10,
      testPath: 'tests/issue-1.test.ts',
      filesChanged: 3,
      insertions: 12,
      deletions: 4
    });
    const readyFilesOnly = makeReadyLedger(2, 'Files only', { filesChanged: 1, failingOutput: 'boom' });
    const readyInsertionsOnly = makeReadyLedger(3, 'Insertions only', { insertions: 5, passingOutput: 'ok' });
    const readyDeletionsOnly = makeReadyLedger(4, 'Deletions only', { deletions: 2, gateStatus: 'passed' });
    const readyMissingEvidence = makeReadyLedger(5, 'Missing evidence', {});
    const needsHumanWithQuestion = makeNeedsHumanLedger(6, 'Needs help', 'needs env access', 'Can you confirm the API key?');
    const needsHumanWithoutQuestion = makeNeedsHumanLedger(7, 'Needs more detail', 'flaky environment');
    const notReproWithQuestion = makeNotReproLedger(8, 'No repro', 'Can you share a failing case?');
    const notReproWithoutQuestion = makeNotReproLedger(9, 'No repro draft');
    const inProgressQueued = newLedger(10, 'Queued work');
    const inProgressTriaged = transition(newLedger(11, 'Triaged work'), 'triaged');
    const inProgressFix = transition(transition(transition(transition(newLedger(12, 'Fixing work'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing');
    const inProgressGate = transition(transition(transition(transition(transition(transition(newLedger(13, 'Gate work'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'), 'fix_verified_green'), 'gate_pending');

    const logs: LogEntry[] = Array.from({ length: 51 }, (_, index) => ({
      ts: `2026-12-19T${String(index % 24).padStart(2, '0')}:00:00.000Z`,
      actor: 'tests',
      issue: index + 1,
      event: `event-${index}`,
      detail: {}
    }));

    const report = buildMorningReport(
      [readyFull, readyFilesOnly, readyInsertionsOnly, readyDeletionsOnly, readyMissingEvidence, needsHumanWithQuestion, needsHumanWithoutQuestion, notReproWithQuestion, notReproWithoutQuestion, inProgressQueued, inProgressTriaged, inProgressFix, inProgressGate],
      logs,
      { spentUsd: 7.5, spendCapUsd: 12 },
      new Date('2026-12-19T07:00:00.000Z')
    );

    expect(report.headline).toBe('5 bugs proven and fixed, 2 bugs needs a human, 2 bugs not reproducible, and 4 bugs still in progress');
    expect(report.totals).toEqual({ examined: 13, provenAndFixed: 5, needsHuman: 2, notReproducible: 2, inProgress: 4 });
    expect(report.readyToMerge).toHaveLength(5);
    expect(report.needsHuman).toEqual([
      { issueNumber: 6, title: 'Needs help', reason: 'needs env access', questionDraft: 'Can you confirm the API key?' },
      { issueNumber: 7, title: 'Needs more detail', reason: 'flaky environment', questionDraft: undefined }
    ]);
    expect(report.notReproducible).toEqual([
      { issueNumber: 8, title: 'No repro', questionDraft: 'Can you share a failing case?' },
      { issueNumber: 9, title: 'No repro draft', questionDraft: undefined }
    ]);
    expect(report.inProgress).toEqual([
      { issueNumber: 10, title: 'Queued work', state: 'queued', checkpoint: 0 },
      { issueNumber: 11, title: 'Triaged work', state: 'triaged', checkpoint: 1 },
      { issueNumber: 12, title: 'Fixing work', state: 'fix_writing', checkpoint: 4 },
      { issueNumber: 13, title: 'Gate work', state: 'gate_pending', checkpoint: 6 }
    ]);
    expect(report.timeline).toHaveLength(50);
    expect(report.timeline[0]).toBe('00:00:00 tests · #25 · event-24');
    expect(report.timeline[49]).toBe('23:00:00 tests · #48 · event-47');
    expect(report.spend).toEqual({ spentUsd: 7.5, capUsd: 12 });

    const markdown = renderMorningReportMarkdown(report);
    expect(markdown).toContain('PR: https://example.test/pr/1');
    expect(markdown).toContain('PR #10');
    expect(markdown).toContain('Test path: tests/issue-1.test.ts');
    expect(markdown).toContain('Gate status: passed');
    expect(markdown).toContain('- [x] Test failed before the fix');
    expect(markdown).toContain('- [x] Passes after fix');
    expect(markdown).toContain('- [x] Gate status recorded');
    expect(markdown).toContain('Diff: 3 files changed, 12 insertions, 4 deletions');
    expect(markdown).toContain('Diff: 1 files changed');
    expect(markdown).toContain('Diff: 5 insertions');
    expect(markdown).toContain('Diff: 2 deletions');
    expect(markdown).toContain('Diff: not recorded');
    expect(markdown).toContain('Reason: needs env access');
    expect(markdown).toContain('> Can you confirm the API key?');
    expect(markdown).toContain('> not recorded');
    expect(markdown).toContain('State: queued');
    expect(markdown).toContain('Checkpoint: 0');
    expect(markdown).toContain('State: gate_pending');
    expect(markdown).toContain('Checkpoint: 6');
    expect(markdown).toContain('$7.5 of $12 cap');
  });

  it('uses singular and plural headlines honestly', () => {
    expect(buildMorningReport([makeReadyLedger(1, 'Ready', { failingOutput: 'boom' })], [], {}).headline).toBe('1 bug proven and fixed');
    expect(buildMorningReport([makeInProgressLedger(2, 'One in progress', 'gate_pending')], [], {}).headline).toBe('1 bug still in progress');
    expect(buildMorningReport([makeNeedsHumanLedger(3, 'One human', 'needs more info')], [], {}).headline).toBe('1 bug needs a human');
    expect(buildMorningReport([makeNotReproLedger(4, 'One not repro')], [], {}).headline).toBe('1 bug not reproducible');
    expect(buildMorningReport([], [], {}).headline).toBe('No bugs were proven and fixed');
  });

  it('renders empty sections as None. and escapes pipes in markdown', () => {
    const markdown = renderMorningReportMarkdown(buildMorningReport([], [], { spentUsd: undefined, spendCapUsd: undefined }, new Date('2026-12-19T07:00:00.000Z')));
    expect(markdown).toContain('## Ready to merge\nNone.\n');
    expect(markdown).toContain('## Needs a human\nNone.\n');
    expect(markdown).toContain('## Not reproducible\nNone.\n');
    expect(markdown).toContain('## Still in progress\nNone.\n');
    expect(markdown).toContain('## Spend\nnot recorded\n');
    expect(markdown).toContain('## Timeline\n```\nNone.\n```');

    const withPipe = renderMorningReportMarkdown(buildMorningReport([makeReadyLedger(11, 'Title with | pipe', { failingOutput: 'boom' })], [], {}));
    expect(withPipe).toContain('### #11 Title with \\| pipe');
  });
});
