import { readdir } from 'node:fs/promises';
import { loadConfig } from './config.js';
import { join } from 'node:path';
import { buildMorningReport, renderMorningReportMarkdown } from './crew/reporter.js';
import { ISSUE_STATES, listLedgers, resumePlan } from './ledger/ledger.js';
import { RunLog } from './ledger/log.js';

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

export const USAGE = `proofwatch shift start|resume|status|report|plug-test
proofwatch --help

Spend cap is configured in proofwatch.config.json.
start/report/plug-test are scaffolded for later milestones.`;

export async function runCli(argv: string[], io: CliIo, configPath = 'proofwatch.config.json'): Promise<number> {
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
  if (cmd === 'start' || cmd === 'plug-test') {
    io.out(`proofwatch shift ${cmd}: not implemented yet (milestone 1 scaffold)`);
    return 0;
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
      const runFiles = names.filter((name) => /^run-.*\.jsonl$/.test(name)).sort();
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
