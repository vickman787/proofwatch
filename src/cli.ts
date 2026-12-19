import { readdir } from 'node:fs/promises';
import type { EventEmitter } from 'node:events';
import type { Server } from 'node:http';
import { loadConfig } from './config.js';
import { join } from 'node:path';
import { buildMorningReport, renderMorningReportMarkdown } from './crew/reporter.js';
import { ISSUE_STATES, listLedgers, resumePlan } from './ledger/ledger.js';
import { RunLog } from './ledger/log.js';
import { nextReportTimeMs, parseStartArgs, runShiftStart, type ShiftRuntimeDeps } from './shift/start.js';
import { runPlugTest, runFixtureShift } from './shift/plugTest.js';
import { dashboardOptionsFromEnv, startDashboard } from './web/server.js';

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

export const USAGE = `proofwatch shift start [--dry-run] [--max-issues <n>] [--issue <n>] [--retry] [--recheck-minutes <n>]
proofwatch shift dashboard [--port <n>] [--host <h>]
proofwatch shift resume|status|report|plug-test
proofwatch --help

Spend cap is configured in proofwatch.config.json.
dashboard serves the morning report and live view (default 127.0.0.1:4173; --port 0 picks a free port).
plug-test runs the fixture kill/resume evidence check.
--recheck-minutes: after queue empties, re-run ready branch suites every n minutes until report time.
--retry: retry issues marked needs_human instead of skipping them.`;

export interface DashboardArgs {
  port: number;
  host: string;
}

export const DEFAULT_DASHBOARD_PORT = 4173;
export const DEFAULT_DASHBOARD_HOST = '127.0.0.1';

export function parseDashboardArgs(args: string[]): DashboardArgs {
  const result: DashboardArgs = { port: DEFAULT_DASHBOARD_PORT, host: DEFAULT_DASHBOARD_HOST };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--port' || arg === '--host') {
      const value = args[i + 1];
      if (!value || value.startsWith('--') || value.trim() === '') throw new Error(`Missing value for ${arg}`);
      if (arg === '--port') {
        const trimmed = value.trim();
        const parsed = Number.parseInt(trimmed, 10);
        if (!Number.isInteger(parsed) || String(parsed) !== trimmed || parsed < 0 || parsed > 65535) {
          throw new Error(`Invalid value for --port: ${value} (expected an integer 0-65535)`);
        }
        result.port = parsed;
      } else {
        result.host = value;
      }
      i += 1;
      continue;
    }
    throw new Error(`Unknown flag: ${arg}`);
  }
  return result;
}

/**
 * Resolves once the dashboard server is closed, closing it on SIGINT/SIGTERM.
 * `signals` defaults to `process`; tests pass a stand-in EventEmitter so they can
 * drive shutdown without emitting real process signals.
 */
export function waitForDashboardShutdown(server: Server, signals: EventEmitter = process): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const cleanup = (): void => {
      signals.off('SIGINT', onSignal);
      signals.off('SIGTERM', onSignal);
      server.off('close', onClose);
    };
    const finish = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onSignal = (): void => {
      if (settled) return;
      server.close(() => finish());
    };
    const onClose = (): void => finish();
    signals.on('SIGINT', onSignal);
    signals.on('SIGTERM', onSignal);
    server.on('close', onClose);
    if (!server.listening) finish();
  });
}

export interface CliOptions {
  startDeps?: Partial<ShiftRuntimeDeps>;
  env?: NodeJS.ProcessEnv;
  /**
   * Dashboard test seams. `startDashboard` replaces the real server start (the same
   * DashboardOptions are passed through), and `signals` replaces `process` for
   * SIGINT/SIGTERM handling. The command still blocks until the server closes, so
   * tests can drive shutdown by emitting on an injected emitter.
   */
  dashboardDeps?: { startDashboard?: typeof startDashboard; signals?: EventEmitter };
}

export async function runCli(argv: string[], io: CliIo, configPath = 'proofwatch.config.json', options?: CliOptions): Promise<number> {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === 'help') {
    io.out(USAGE);
    return 0;
  }

  if (argv[0] !== 'shift') {
    io.err(`unknown command: ${argv.join(' ')}`);
    io.err(USAGE);
    return 2;
  }

  const cmd = argv[1];
  if (cmd === 'plug-test') {
    const result = await runPlugTest({ out: io.out });
    return result.pass ? 0 : 1;
  }
  if (cmd === 'plug-fixture') {
    try {
      const rootIndex = argv.indexOf('--root');
      const rootDir = rootIndex >= 0 ? argv[rootIndex + 1] : undefined;
      if (!rootDir) throw new Error('Missing value for --root');
      await runFixtureShift(rootDir, io.out);
      return 0;
    } catch (error) {
      io.err(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }
  if (cmd === 'start') {
    let startArgs;
    try { startArgs = parseStartArgs(argv.slice(2)); } catch (error) { io.err(error instanceof Error ? error.message : String(error)); return 2; }
    try {
      const config = await loadConfig(configPath);
      const startedAt = new Date();
      await runShiftStart({
        config,
        env: options?.env,
        out: io.out,
        deps: options?.startDeps,
        now: () => new Date(),
        dryRun: startArgs.dryRun,
        maxIssues: startArgs.maxIssues,
        issue: startArgs.issue,
        retry: startArgs.retry,
        recheckIntervalMs: startArgs.recheckIntervalMs,
        recheckUntilMs: startArgs.recheckIntervalMs ? nextReportTimeMs(config.reportBy, startedAt) : undefined
      });
      return 0;
    } catch (error) {
      io.err(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  if (cmd === 'dashboard') {
    let dashboardArgs;
    try {
      dashboardArgs = parseDashboardArgs(argv.slice(2));
    } catch (error) {
      io.err(error instanceof Error ? error.message : String(error));
      return 2;
    }

    let config;
    try {
      config = await loadConfig(configPath);
    } catch (error) {
      io.err(error instanceof Error ? error.message : String(error));
      return 1;
    }

    const start = options?.dashboardDeps?.startDashboard ?? startDashboard;
    const env = options?.env ?? process.env;
    try {
      const { server, url } = await start(
        dashboardOptionsFromEnv(env, {
          ledgerDir: config.ledgerDir,
          logDir: config.logDir,
          spendCapUsd: config.spendCapUsd,
          port: dashboardArgs.port,
          host: dashboardArgs.host
        })
      );
      io.out(`Proofwatch dashboard: ${url}`);
      await waitForDashboardShutdown(server, options?.dashboardDeps?.signals);
      return 0;
    } catch (error) {
      io.err(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  if (cmd !== 'status' && cmd !== 'resume' && cmd !== 'report') {
    io.err(`unknown command: ${argv.join(' ')}`);
    io.err(USAGE);
    return 2;
  }

  let config;
  try {
    config = await loadConfig(configPath);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }

  if (cmd === 'report') {
    const ledgers = await listLedgers(config.ledgerDir);
    let entries = [] as Awaited<ReturnType<RunLog['readAll']>>;
    try {
      const names = await readdir(config.logDir);
      const runFiles = names.filter((name) => /^run-.*\.jsonl$/.test(name)).sort((a, b) => a.localeCompare(b));
      if (runFiles.length > 0) {
        const log = new RunLog(join(config.logDir, runFiles[runFiles.length - 1]));
        entries = await log.readAll();
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT')) throw error;
    }
    const report = buildMorningReport(ledgers, entries, { spendCapUsd: config.spendCapUsd });
    io.out(renderMorningReportMarkdown(report));
    return 0;
  }

  const ledgers = await listLedgers(config.ledgerDir);

  if (cmd === 'status') {
    io.out(`fork repo: ${config.forkRepo}`);
    io.out(`spend cap USD: ${config.spendCapUsd}`);
    io.out(`issue count: ${ledgers.length}`);
    if (ledgers.length === 0) {
      io.out('no issues in ledger yet');
      return 0;
    }
    for (const state of ISSUE_STATES) {
      const count = ledgers.filter((ledger) => ledger.state === state).length;
      if (count > 0) io.out(`${state}: ${count}`);
    }
    return 0;
  }

  const plan = resumePlan(ledgers);
  for (const ledger of plan.skip) io.out(`skip #${ledger.issueNumber} · already done (${ledger.state})`);
  for (const ledger of plan.resume) {
    const done = ledger.state === 'pr_ready' || ledger.state === 'not_reproducible' || ledger.state === 'needs_human';
    if (done) {
      io.out(`skip #${ledger.issueNumber} · already done (${ledger.state})`);
    } else {
      io.out(`resume #${ledger.issueNumber} at ${ledger.state} (checkpoint ${ledger.checkpoint})`);
    }
  }
  if (plan.skip.length === 0 && plan.resume.length === 0) io.out('nothing to resume');
  return 0;
}
