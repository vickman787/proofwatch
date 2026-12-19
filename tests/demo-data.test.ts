import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadDashboardData } from '../src/web/server.js';
import { renderMorningReportPage, renderNightShiftPage } from '../src/web/render.js';

const BANNER = 'Demo data — sample shift, not a real run';

async function demoData() {
  return loadDashboardData({ ledgerDir: 'unused', logDir: 'unused', demo: true, demoDir: 'demo', spendCapUsd: 20 });
}

describe('demo fixtures', () => {
  it('loads the sample ledgers and run log from demo/', async () => {
    const data = await demoData();
    expect(data.demo).toBe(true);
    expect(data.ledgers).toHaveLength(5);
    expect(data.ledgers.map((ledger) => ledger.issueNumber)).toEqual([101, 102, 103, 104, 105]);
    expect(data.ledgers.every((ledger) => ledger.title.startsWith('[sample] '))).toBe(true);
    expect(data.report.totals).toEqual({ examined: 5, provenAndFixed: 2, needsHuman: 1, notReproducible: 1, inProgress: 1 });
    expect(data.log.length).toBeGreaterThan(0);
    expect(data.log.some((entry) => entry.event === 'shift_resume')).toBe(true);
  });

  it('shows the demo banner and the sample titles on both pages', async () => {
    const data = await demoData();
    const morning = renderMorningReportPage(data);
    expect(morning).toContain(BANNER);
    expect(morning).toContain('[sample]');
    const live = renderNightShiftPage(data);
    expect(live).toContain(BANNER);
    expect(live).toContain('[sample]');
  });

  it('ships a sample morning report on disk', async () => {
    const markdown = await readFile(join('demo', 'report.md'), 'utf8');
    expect(markdown.split('\n')[0]).toContain('sample demo data');
  });
});
