import { formatLogLine, type LogEntry } from '../ledger/log.js';
import type { IssueLedger } from '../ledger/ledger.js';

export interface ShiftInfo {
  shiftId?: string;
  startedAt?: string;
  endedAt?: string;
  spentUsd?: number;
  spendCapUsd?: number;
  crashes?: number;
  resumes?: number;
}

export interface MorningReport {
  generatedAt: string;
  headline: string;
  totals: {
    examined: number;
    provenAndFixed: number;
    needsHuman: number;
    notReproducible: number;
    inProgress: number;
  };
  readyToMerge: Array<{
    issueNumber: number;
    title: string;
    prUrl?: string;
    prNumber?: number;
    testPath?: string;
    gateStatus?: string;
    diff: { filesChanged?: number; insertions?: number; deletions?: number };
    evidence: string[];
  }>;
  needsHuman: Array<{ issueNumber: number; title: string; reason: string; questionDraft?: string }>;
  notReproducible: Array<{ issueNumber: number; title: string; questionDraft?: string }>;
  inProgress: Array<{ issueNumber: number; title: string; state: string; checkpoint: number }>;
  timeline: string[];
  spend: { spentUsd: number | null; capUsd: number | null };
  shift: ShiftInfo;
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function headlineFor(report: MorningReport['totals']): string {
  const parts: string[] = [];
  if (report.provenAndFixed > 0) parts.push(`${pluralize(report.provenAndFixed, 'bug')} proven and fixed`);
  if (report.needsHuman > 0) parts.push(`${pluralize(report.needsHuman, 'bug')} needs a human`);
  if (report.notReproducible > 0) parts.push(`${pluralize(report.notReproducible, 'bug')} not reproducible`);
  if (report.inProgress > 0) parts.push(`${pluralize(report.inProgress, 'bug')} still in progress`);
  if (parts.length === 0) return 'No bugs were proven and fixed';
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
}

function diffSummary(ledger: IssueLedger): { filesChanged?: number; insertions?: number; deletions?: number } {
  const { filesChanged, insertions, deletions } = ledger.outputs;
  const diff: { filesChanged?: number; insertions?: number; deletions?: number } = {};
  if (typeof filesChanged === 'number') diff.filesChanged = filesChanged;
  if (typeof insertions === 'number') diff.insertions = insertions;
  if (typeof deletions === 'number') diff.deletions = deletions;
  return diff;
}

function evidenceFor(ledger: IssueLedger): string[] {
  const evidence: string[] = [];
  if (ledger.outputs.failingOutput) evidence.push('failed before fix');
  if (ledger.outputs.passingOutput) evidence.push('passes after fix');
  if (ledger.outputs.gateStatus) evidence.push(`gate status: ${ledger.outputs.gateStatus}`);
  const { filesChanged, insertions, deletions } = ledger.outputs;
  if (typeof filesChanged === 'number' || typeof insertions === 'number' || typeof deletions === 'number') {
    const bits: string[] = [];
    if (typeof filesChanged === 'number') bits.push(`${filesChanged} file${filesChanged === 1 ? '' : 's'} changed`);
    if (typeof insertions === 'number') bits.push(`${insertions} insertions`);
    if (typeof deletions === 'number') bits.push(`${deletions} deletions`);
    evidence.push(`diff: ${bits.join(', ')}`);
  }
  return evidence;
}

export function buildMorningReport(ledgers: IssueLedger[], logEntries: LogEntry[], shift: ShiftInfo = {}, now = new Date()): MorningReport {
  const readyToMerge = ledgers.filter((ledger) => ledger.state === 'pr_ready').map((ledger) => ({
    issueNumber: ledger.issueNumber,
    title: ledger.title,
    prUrl: ledger.outputs.prUrl,
    prNumber: ledger.outputs.prNumber,
    testPath: ledger.outputs.testPath,
    gateStatus: ledger.outputs.gateStatus,
    diff: diffSummary(ledger),
    evidence: evidenceFor(ledger)
  }));
  const needsHuman = ledgers.filter((ledger) => ledger.state === 'needs_human').map((ledger) => ({
    issueNumber: ledger.issueNumber,
    title: ledger.title,
    reason: ledger.needsHumanReason ?? 'not recorded',
    questionDraft: ledger.outputs.questionDraft
  }));
  const notReproducible = ledgers.filter((ledger) => ledger.state === 'not_reproducible').map((ledger) => ({
    issueNumber: ledger.issueNumber,
    title: ledger.title,
    questionDraft: ledger.outputs.questionDraft
  }));
  const inProgress = ledgers.filter((ledger) => !['pr_ready', 'needs_human', 'not_reproducible'].includes(ledger.state)).map((ledger) => ({
    issueNumber: ledger.issueNumber,
    title: ledger.title,
    state: ledger.state,
    checkpoint: ledger.checkpoint
  }));
  const timeline = [...logEntries]
    .sort((a, b) => a.ts.localeCompare(b.ts))
    .slice(-50)
    .map((entry) => formatLogLine(entry));

  const report: MorningReport = {
    generatedAt: now.toISOString(),
    headline: headlineFor({
      examined: ledgers.length,
      provenAndFixed: readyToMerge.length,
      needsHuman: needsHuman.length,
      notReproducible: notReproducible.length,
      inProgress: inProgress.length
    }),
    totals: {
      examined: ledgers.length,
      provenAndFixed: readyToMerge.length,
      needsHuman: needsHuman.length,
      notReproducible: notReproducible.length,
      inProgress: inProgress.length
    },
    readyToMerge,
    needsHuman,
    notReproducible,
    inProgress,
    timeline,
    spend: { spentUsd: shift.spentUsd ?? null, capUsd: shift.spendCapUsd ?? null },
    shift
  };
  return report;
}

function escapePipes(value: string): string {
  return value.replace(/\|/g, '\\|');
}

function sectionOrNone(lines: string[]): string[] {
  return lines.length > 0 ? lines : ['None.'];
}

export function renderMorningReportMarkdown(report: MorningReport): string {
  const lines: string[] = ['# Morning Report', '', report.headline, '', '| Metric | Count |', '| --- | ---: |', `| Examined | ${report.totals.examined} |`, `| Proven and fixed | ${report.totals.provenAndFixed} |`, `| Needs a human | ${report.totals.needsHuman} |`, `| Not reproducible | ${report.totals.notReproducible} |`, `| In progress | ${report.totals.inProgress} |`, ''];

  lines.push('## Ready to merge');
  if (report.readyToMerge.length === 0) {
    lines.push('None.', '');
  } else {
    for (const item of report.readyToMerge) {
      lines.push(`### #${item.issueNumber} ${escapePipes(item.title)}`);
      if (item.prUrl) lines.push(`PR: ${item.prUrl}`);
      if (item.prNumber !== undefined) lines.push(`PR #${item.prNumber}`);
      if (item.testPath) lines.push(`Test path: ${item.testPath}`);
      if (item.gateStatus) lines.push(`Gate status: ${item.gateStatus}`);
      lines.push(item.evidence.includes('failed before fix') ? '- [x] Test failed before the fix' : '- [ ] Test failed before the fix not recorded');
      lines.push(item.evidence.includes('passes after fix') ? '- [x] Passes after fix' : '- [ ] Passes after fix not recorded');
      lines.push(item.evidence.some((line) => line.startsWith('gate status:')) ? '- [x] Gate status recorded' : '- [ ] Gate status not recorded');
      if (item.diff.filesChanged !== undefined || item.diff.insertions !== undefined || item.diff.deletions !== undefined) {
        const parts: string[] = [];
        if (item.diff.filesChanged !== undefined) parts.push(`${item.diff.filesChanged} files changed`);
        if (item.diff.insertions !== undefined) parts.push(`${item.diff.insertions} insertions`);
        if (item.diff.deletions !== undefined) parts.push(`${item.diff.deletions} deletions`);
        lines.push(`Diff: ${parts.join(', ')}`);
      } else {
        lines.push('Diff: not recorded');
      }
      lines.push('');
    }
  }

  lines.push('## Needs a human');
  lines.push(...sectionOrNone(report.needsHuman.map((item) => [`### #${item.issueNumber} ${escapePipes(item.title)}`, `Reason: ${item.reason}`, item.questionDraft ? `> ${item.questionDraft}` : '> not recorded', ''].join('\n'))), '');

  lines.push('## Not reproducible');
  lines.push(...sectionOrNone(report.notReproducible.map((item) => [`### #${item.issueNumber} ${escapePipes(item.title)}`, item.questionDraft ? `> ${item.questionDraft}` : '> not recorded', ''].join('\n'))), '');

  lines.push('## Still in progress');
  lines.push(...sectionOrNone(report.inProgress.map((item) => `### #${item.issueNumber} ${escapePipes(item.title)}\nState: ${item.state}\nCheckpoint: ${item.checkpoint}\n`)), '');

  lines.push('## Spend');
  lines.push(report.spend.spentUsd === null || report.spend.capUsd === null ? 'not recorded' : `$${report.spend.spentUsd} of $${report.spend.capUsd} cap`, '');

  lines.push('## Timeline');
  lines.push('```');
  lines.push(...(report.timeline.length > 0 ? report.timeline : ['None.']));
  lines.push('```');

  return `${lines.join('\n')}\n`;
}
