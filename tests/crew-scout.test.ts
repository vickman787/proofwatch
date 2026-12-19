import { describe, expect, it } from 'vitest';
import { isReproducibleCandidate, rankIssues } from '../src/crew/scout.js';
import type { BugIssue } from '../src/tools/github.js';

function issue(overrides: Partial<BugIssue> & Pick<BugIssue, 'number' | 'title' | 'body'>): BugIssue {
  return {
    number: overrides.number,
    title: overrides.title,
    body: overrides.body,
    labels: overrides.labels ?? [],
    url: overrides.url ?? `https://example.test/issues/${overrides.number}`,
    createdAt: overrides.createdAt ?? '2026-12-19T00:00:00Z',
    comments: overrides.comments ?? 0
  };
}

describe('isReproducibleCandidate', () => {
  it('drops issues with excluded labels', () => {
    expect(isReproducibleCandidate(issue({ number: 1, title: 'Bug', body: 'a'.repeat(40), labels: ['enhancement'] }))).toBe(false);
    expect(isReproducibleCandidate(issue({ number: 2, title: 'Bug', body: 'a'.repeat(40), labels: ['Feature'] }))).toBe(false);
    expect(isReproducibleCandidate(issue({ number: 3, title: 'Bug', body: 'a'.repeat(40), labels: ['question'] }))).toBe(false);
    expect(isReproducibleCandidate(issue({ number: 4, title: 'Bug', body: 'a'.repeat(40), labels: ['documentation'] }))).toBe(false);
    expect(isReproducibleCandidate(issue({ number: 5, title: 'Bug', body: 'a'.repeat(40), labels: ['wontfix'] }))).toBe(false);
    expect(isReproducibleCandidate(issue({ number: 6, title: 'Bug', body: 'a'.repeat(40), labels: ['duplicate'] }))).toBe(false);
  });

  it('drops issues with excluded titles', () => {
    expect(isReproducibleCandidate(issue({ number: 7, title: '[feature] add this', body: 'a'.repeat(40) }))).toBe(false);
    expect(isReproducibleCandidate(issue({ number: 8, title: 'feature request: do it', body: 'a'.repeat(40) }))).toBe(false);
    expect(isReproducibleCandidate(issue({ number: 9, title: 'question: how does this work?', body: 'a'.repeat(40) }))).toBe(false);
  });

  it('drops short bodies', () => {
    expect(isReproducibleCandidate(issue({ number: 10, title: 'Bug', body: 'too short' }))).toBe(false);
  });
});

describe('rankIssues', () => {
  it('scores issues and records reasons', () => {
    const ranked = rankIssues([
      issue({ number: 1, title: 'Crash on save', body: 'bug '.repeat(30) + '```traceback```', labels: ['bug'], comments: 3 }),
      issue({ number: 2, title: 'Wrong value', body: 'steps to reproduce\n'.repeat(6), labels: [], comments: 4 })
    ]);

    expect(ranked).toHaveLength(2);
    expect(ranked[0]).toMatchObject({
      issue: { number: 1, title: 'Crash on save', body: expect.any(String), labels: ['bug'], url: expect.any(String), createdAt: expect.any(String), comments: 3 },
      score: 40 + 1 + 10 + 6 + 5,
      reasons: expect.arrayContaining(['labelled bug (+40)', 'body detail (+1)', 'includes reproduction clues (+10)', 'community comments (+6)', 'title signals failure (+5)'])
    });
    expect(ranked[1]).toMatchObject({
      issue: { number: 2, title: 'Wrong value', body: expect.any(String), labels: [], url: expect.any(String), createdAt: expect.any(String), comments: 4 },
      score: 24,
      reasons: expect.arrayContaining(['includes reproduction clues (+10)', 'community comments (+8)'])
    });
  });

  it('orders by score then issue number and respects maxIssues', () => {
    const ranked = rankIssues([
      issue({ number: 3, title: 'Broken', body: 'a'.repeat(100), labels: ['bug'], comments: 0 }),
      issue({ number: 1, title: 'Broken', body: 'a'.repeat(100), labels: ['bug'], comments: 0 }),
      issue({ number: 2, title: 'Broken', body: 'a'.repeat(100), labels: ['bug'], comments: 0 })
    ]);

    expect(ranked.map((item) => item.issue.number)).toEqual([1, 2, 3]);
    expect(rankIssues(ranked.map((item) => item.issue), { maxIssues: 2 }).map((item) => item.issue.number)).toEqual([1, 2]);
  });

  it('returns an empty list for empty input', () => {
    expect(rankIssues([])).toEqual([]);
  });
});
