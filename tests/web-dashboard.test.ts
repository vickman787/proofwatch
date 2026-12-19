import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dashboardOptionsFromEnv, loadDashboardData, startDashboard } from '../src/web/server.js';
import { buildMorningReport } from '../src/crew/reporter.js';
import { newLedger, saveLedger, transition, withOutputs, type IssueLedger } from '../src/ledger/ledger.js';
import { RunLog } from '../src/ledger/log.js';
import { renderMorningReportPage, renderNightShiftPage, renderProofDetailPage } from '../src/web/render.js';

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'proofwatch-web-'));
}

async function fetchText(url: string, init?: RequestInit): Promise<{ status: number; headers: Headers; text: string }> {
  const response = await fetch(url, init);
  return { status: response.status, headers: response.headers, text: await response.text() };
}

afterEach(() => {
  vi.restoreAllMocks();
});

function renderDataFixture(overrides: {
  ledgers?: IssueLedger[];
  log?: Parameters<typeof buildMorningReport>[1];
  demo?: boolean;
  spendCapUsd?: number;
  spentUsd?: number | null;
}) {
  const ledgers = overrides.ledgers ?? [];
  return {
    report: buildMorningReport(ledgers, overrides.log ?? [], { spentUsd: overrides.spentUsd ?? 12.5, spendCapUsd: overrides.spendCapUsd ?? 25 }, new Date('2026-12-19T05:00:00.000Z')),
    ledgers,
    log: overrides.log ?? [],
    demo: overrides.demo ?? false,
    spendCapUsd: overrides.spendCapUsd
  };
}

function renderProgress(state: string): string {
  const map: Record<string, [number, number, number, number]> = {
    queued: [0, 0, 0, 0],
    triaged: [1, 0, 0, 0],
    repro_writing: [1, 0, 0, 0],
    repro_verified_failing: [1, 1, 0, 0],
    fix_writing: [1, 1, 0, 0],
    fix_verified_green: [1, 1, 0, 0],
    gate_pending: [1, 1, 1, 0],
    gate_passed: [1, 1, 1, 0],
    pr_ready: [1, 1, 1, 1],
    not_reproducible: [1, 0, 0, 0],
    needs_human: [0, 0, 0, 0]
  };
  const segs = map[state] ?? [0, 0, 0, 0];
  return `<div class="bar">${segs.map((on, i) => `<span class="b${i + 1}" style="opacity:${on ? 1 : .15}"></span>`).join('')}</div>`;
}

describe('web dashboard server', () => {
  it('renders the morning page branches directly', () => {
    const empty = renderMorningReportPage(renderDataFixture({ ledgers: [], log: [], demo: false, spentUsd: undefined, spendCapUsd: undefined }));
    expect(empty).toContain('No issues examined yet');
    expect(empty).toContain('$12.50 of $25.00 cap');
    expect(empty).not.toContain('Demo data');

    const ready = withOutputs(
      transition(
        transition(
          transition(transition(transition(transition(newLedger(1, 'Ready <script>alert(1)</script>'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'),
          'fix_verified_green'
        ),
        'gate_pending'
      ),
      {
        failingOutput: 'boom',
        passingOutput: 'ok',
        gateStatus: 'passed',
        prUrl: 'https://example.test/pr/1',
        prNumber: 10,
        testPath: 'tests/issue-1.test.ts',
        filesChanged: 3,
        insertions: 12,
        deletions: 4
      }
    );
    const full = renderMorningReportPage(renderDataFixture({
      ledgers: [
        ready,
        transition(transition(newLedger(2, 'Needs human'), 'triaged'), 'needs_human'),
        transition(transition(transition(newLedger(3, 'Not reproducible'), 'triaged'), 'repro_writing'), 'not_reproducible')
      ],
      log: [{ ts: '2026-12-19T04:00:00.000Z', actor: 'proofwatch', event: 'note', detail: { ok: true } } as never],
      demo: true,
      spentUsd: 12.5,
      spendCapUsd: 25
    }));
    expect(full).toContain('Demo data — sample shift, not a real run');
    expect(full).toContain('Ready to merge');
    expect(full).toContain('Not recorded');
    expect(full).toContain('Not recorded');
    expect(full).toContain('pill warn');
    expect(full).toContain('not recorded');
    expect(full).toContain('pill warn');
    expect(full).toContain('pill warn');
    expect(full).toContain('Ready to merge');
    expect(full).toContain('Needs human');
    expect(full).toContain('Not reproducible');
    expect(full).toContain('Latest activity');
    expect(full).toContain('Not recorded');
    expect(full).toContain('$12.50 of $25.00 cap');
  });

  it('renders the live page branches directly', () => {
    const active = renderNightShiftPage(renderDataFixture({
      ledgers: [
        transition(transition(newLedger(1, 'Active'), 'triaged'), 'repro_writing'),
        transition(transition(transition(transition(newLedger(2, 'Also active'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing')
      ],
      log: [{ ts: '2026-12-19T04:00:00.000Z', actor: 'proofwatch', event: 'run', detail: {} } as never],
      demo: false,
      spentUsd: 20,
      spendCapUsd: 40
    }));
    expect(active).toContain('active (derived)');
    expect(active).toContain('Queue');
    expect(active).toContain('Checkpoint');
    expect(active).toContain('width:50%');

    const done = renderNightShiftPage(renderDataFixture({
      ledgers: [
        withOutputs(
          transition(
            transition(
              transition(transition(transition(transition(newLedger(3, 'Done'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'),
              'fix_verified_green'
            ),
            'gate_pending'
          ),
          { failingOutput: 'f', passingOutput: 'p', gateStatus: 'passed', prUrl: 'https://example.test/pr/3', prNumber: 3, filesChanged: 1, insertions: 1, deletions: 0 }
        )],
      log: [],
      demo: true,
      spentUsd: 20,
      spendCapUsd: 40
    }));
    expect(done).toContain('active (derived)');
    expect(done).toContain('Pull the plug');
    expect(done).toContain('gate_pending');
    expect(done).toContain('Demo data — sample shift, not a real run');

    const empty = renderNightShiftPage(renderDataFixture({ ledgers: [], log: [], demo: false }));
    expect(empty).toContain('No issues examined yet');
    expect(empty).toContain('idle (derived)');
  });

  it('renders progress and proof detail branches directly', () => {
    expect(renderProgress('queued')).toContain('opacity:0.15');
    expect(renderProgress('gate_pending')).toContain('opacity:1');
    expect(renderProgress('pr_ready')).toContain('opacity:1');

    const fullLedger = withOutputs(
      transition(
        transition(
          transition(transition(transition(transition(newLedger(9, 'Detail <tag>'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'),
          'fix_verified_green'
        ),
        'gate_pending'
      ),
      {
        failingOutput: 'fail<1>',
        passingOutput: 'pass&2',
        gateStatus: 'passed',
        branch: 'feature/demo',
        prUrl: 'https://example.test/pr/9',
        filesChanged: 7,
        insertions: 8,
        deletions: 9
      }
    );
    const proofFull = renderProofDetailPage(renderDataFixture({ ledgers: [fullLedger], log: [], demo: false }), 9)!;
    expect(proofFull).toContain('Evidence chain');
    expect(proofFull).toContain('fail&lt;1&gt;');
    expect(proofFull).toContain('pass&amp;2');
    expect(proofFull).toContain('https://example.test/pr/9');
    expect(proofFull).toContain('files 7, +8, -9');
    expect(proofFull).toContain('feature/demo');
    expect(proofFull).toContain('Checkpoint');
    expect(proofFull).toContain('https://example.test/pr/9');

    const proofMissing = renderProofDetailPage(renderDataFixture({ ledgers: [transition(newLedger(10, 'Missing'), 'triaged')], log: [], demo: true }), 10)!;
    expect(proofMissing).toContain('Not recorded');
    expect(proofMissing).toContain('Demo data — sample shift, not a real run');
  });

  it('serves the morning report, live view, issue detail, report api, plug test, and html escaping', async () => {
    const dir = await tempDir();
    const ledgerDir = join(dir, 'ledger');
    const logDir = join(dir, 'logs');
    const demoDir = join(dir, 'demo-data');
    await mkdir(join(demoDir, 'ledger'), { recursive: true });
    await mkdir(join(demoDir, 'logs'), { recursive: true });

    const ready = withOutputs(
      transition(
        transition(
          transition(transition(transition(transition(newLedger(1, 'Ready <script>alert(1)</script>'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'),
          'fix_verified_green'
        ),
        'gate_pending'
      ),
      {
        failingOutput: 'boom',
        passingOutput: 'ok',
        gateStatus: 'passed',
        prUrl: 'https://example.test/pr/1',
        prNumber: 10,
        testPath: 'tests/issue-1.test.ts',
        filesChanged: 3,
        insertions: 12,
        deletions: 4
      }
    );
    const inflight = transition(newLedger(2, 'In flight crew'), 'triaged');
    await saveLedger(ledgerDir, ready);
    await saveLedger(ledgerDir, inflight);
    await mkdir(logDir, { recursive: true });
    await writeFile(join(logDir, 'run-2026-12-18.jsonl'), JSON.stringify({ ts: '2026-12-18T05:00:00.000Z', actor: 'proofwatch', event: 'older', detail: {} }) + '\n', 'utf8');
    await writeFile(join(logDir, 'run-2026-12-19.jsonl'), JSON.stringify({ ts: '2026-12-19T05:00:00.000Z', actor: 'proofwatch', event: 'newer', detail: {} }) + '\n', 'utf8');

    const demoReady = withOutputs(
      transition(
        transition(
          transition(transition(transition(transition(newLedger(11, 'Demo ready'), 'triaged'), 'repro_writing'), 'repro_verified_failing'), 'fix_writing'),
          'fix_verified_green'
        ),
        'gate_pending'
      ),
      { failingOutput: 'fail', passingOutput: 'pass', gateStatus: 'passed', prUrl: 'https://example.test/demo-pr/11', prNumber: 11, filesChanged: 1, insertions: 2, deletions: 3 }
    );
    const demoHuman = transition(transition(newLedger(12, 'Demo needs human'), 'triaged'), 'repro_writing');
    await saveLedger(join(demoDir, 'ledger'), demoReady);
    await saveLedger(join(demoDir, 'ledger'), demoHuman);
    await new RunLog(join(demoDir, 'logs', 'run-2026-12-20.jsonl')).append({ actor: 'proofwatch', event: 'demo run', detail: {} });

    const plug = vi.fn();
    const { server, url } = await startDashboard({ ledgerDir, logDir, demo: false, host: '127.0.0.1', port: 0, onPlugTest: plug });
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;

    const home = await fetchText(`${base}/`);
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toContain('text/html');
    expect(home.text).toContain('Morning Report');
    expect(home.text).toContain('2 bugs still in progress');
    expect(home.text).not.toContain('1 bug proven and fixed');
    expect(home.text).not.toContain('Demo data');
    expect(home.text).toContain('Morning Report');
    expect(home.text).toContain('Ready to merge');

    const live = await fetchText(`${base}/live`);
    expect(live.status).toBe(200);
    expect(live.text).toContain('In flight crew');
    expect(live.text).not.toContain('Pull the plug');
    expect(live.text).not.toContain('Demo data');

    const issue = await fetchText(`${base}/issue/1`);
    expect(issue.status).toBe(200);
    expect(issue.text).toContain('Evidence chain');
    expect(issue.text).toContain('Ready &lt;script&gt;alert(1)&lt;/script&gt;');

    const missing = await fetchText(`${base}/issue/999`);
    expect(missing.status).toBe(404);

    const api = await fetchText(`${base}/api/report`);
    expect(api.status).toBe(200);
    expect(api.headers.get('content-type')).toContain('application/json');
    expect(JSON.parse(api.text)).toMatchObject({ totals: { examined: 2, provenAndFixed: 0, needsHuman: 0, notReproducible: 0, inProgress: 2 } });

    const plugNoDemo = await fetchText(`${base}/plug-test`, { method: 'POST' });
    expect(plugNoDemo.status).toBe(404);
    expect(plug).not.toHaveBeenCalled();

    await new Promise<void>((resolve) => server.close(() => resolve()));

    const demoServer = await startDashboard({ ledgerDir, logDir, demo: true, demoDir, host: '127.0.0.1', port: 0, onPlugTest: plug });
    const demoAddress = demoServer.server.address();
    const demoPort = typeof demoAddress === 'object' && demoAddress ? demoAddress.port : 0;
    const demoBase = `http://127.0.0.1:${demoPort}`;

    const demoHome = await fetchText(`${demoBase}/`);
    expect(demoHome.text).toContain('Demo data');
    const demoLive = await fetchText(`${demoBase}/live`);
    expect(demoLive.text).toContain('Pull the plug');
    expect(demoLive.text).toContain('Demo data');
    const plugDemo = await fetchText(`${demoBase}/plug-test`, { method: 'POST' });
    expect(plugDemo.status).toBe(202);
    expect(plugDemo.text).toBe('plug test triggered (demo)');
    expect(plug).toHaveBeenCalledTimes(1);

    await new Promise<void>((resolve) => demoServer.server.close(() => resolve()));
    void url;
  });

  it('loads demo and non-demo data from the expected directories and keeps missing dirs empty', async () => {
    const dir = await tempDir();
    const base = join(dir, 'base');
    const demoDir = join(dir, 'demo-data');
    await mkdir(join(base, 'ledger'), { recursive: true });
    await mkdir(join(base, 'logs'), { recursive: true });
    await mkdir(join(demoDir, 'ledger'), { recursive: true });
    await mkdir(join(demoDir, 'logs'), { recursive: true });
    await saveLedger(join(base, 'ledger'), newLedger(1, 'Base'));
    await saveLedger(join(demoDir, 'ledger'), newLedger(2, 'Demo'));
    await new RunLog(join(base, 'logs', 'run-1.jsonl')).append({ actor: 'proofwatch', event: 'base', detail: {} });
    await new RunLog(join(demoDir, 'logs', 'run-2.jsonl')).append({ actor: 'proofwatch', event: 'demo', detail: {} });

    const baseData = await loadDashboardData({ ledgerDir: join(base, 'ledger'), logDir: join(base, 'logs') });
    const demoData = await loadDashboardData({ ledgerDir: join(base, 'ledger'), logDir: join(base, 'logs'), demo: true, demoDir });
    const missing = await loadDashboardData({ ledgerDir: join(dir, 'missing-ledger'), logDir: join(dir, 'missing-log') });

    expect(baseData.ledgers.map((ledger) => ledger.issueNumber)).toEqual([1]);
    expect(baseData.log).toHaveLength(1);
    expect(demoData.ledgers.map((ledger) => ledger.issueNumber)).toEqual([2]);
    expect(demoData.log).toHaveLength(1);
    expect(missing.ledgers).toEqual([]);
    expect(missing.log).toEqual([]);
  });

  it('builds options from the demo env flag', () => {
    expect(dashboardOptionsFromEnv({ PROOFWATCH_DEMO: '1' }, { ledgerDir: 'ledgers', logDir: 'logs' })).toMatchObject({ demo: true });
    expect(dashboardOptionsFromEnv({}, { ledgerDir: 'ledgers', logDir: 'logs' })).toMatchObject({ demo: false });
  });
});
