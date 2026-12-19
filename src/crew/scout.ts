import type { BugIssue } from '../tools/github.js';

export interface RankedIssue {
  issue: BugIssue;
  score: number;
  reasons: string[];
}

function lower(value: string): string {
  return value.toLowerCase();
}

function hasLabel(issue: BugIssue, labels: string[]): boolean {
  const issueLabels = issue.labels.map(lower);
  return labels.some((label) => issueLabels.includes(label));
}

export function isReproducibleCandidate(issue: BugIssue): boolean {
  const title = lower(issue.title.trim());
  const body = issue.body.trim();
  const bodyLower = lower(body);
  if (body.length < 40) return false;
  if (hasLabel(issue, ['enhancement', 'feature', 'question', 'documentation', 'wontfix', 'duplicate'])) return false;
  if (title.startsWith('[feature]') || title.startsWith('feature request') || title.startsWith('question:')) return false;
  return true;
}

export function rankIssues(issues: BugIssue[], options?: { maxIssues?: number }): RankedIssue[] {
  const ranked = issues
    .filter(isReproducibleCandidate)
    .map((issue) => {
      const reasons: string[] = [];
      let score = 0;
      const labels = issue.labels.map(lower);
      const body = issue.body;
      const title = issue.title;
      if (labels.includes('bug')) {
        score += 40;
        reasons.push('labelled bug (+40)');
      }
      const detail = Math.min(20, Math.floor(body.length / 100));
      if (detail > 0) {
        score += detail;
        reasons.push(`body detail (+${detail})`);
      }
      if (body.includes('```') || /traceback|steps to reproduce/i.test(body)) {
        score += 10;
        reasons.push('includes reproduction clues (+10)');
      }
      const commentBonus = Math.min(10, issue.comments * 2);
      if (commentBonus > 0) {
        score += commentBonus;
        reasons.push(`community comments (+${commentBonus})`);
      }
      if (/error|fail|crash|wrong|broken/i.test(title)) {
        score += 5;
        reasons.push('title signals failure (+5)');
      }
      return { issue, score, reasons };
    })
    .sort((a, b) => (b.score - a.score) || (a.issue.number - b.issue.number));

  return typeof options?.maxIssues === 'number' ? ranked.slice(0, options.maxIssues) : ranked;
}
