import type { IssueLedger } from '../ledger/ledger.js';

export interface RecheckDeps {
  runSuite: (cwd: string) => Promise<{ passed: boolean; output: string }>;
  worktreeFor: (ledger: IssueLedger) => string;
  log: (entry: { actor: string; issue?: number; event: string; detail?: Record<string, unknown> }) => Promise<void>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export interface RecheckResult {
  cycles: number;
  checks: Array<{ issueNumber: number; passed: boolean; at: string }>;
}

const DEFAULT_INTERVAL_MS = 45 * 60 * 1000;

function isRecheckTarget(ledger: IssueLedger): boolean {
  return ledger.state === 'pr_ready' && typeof ledger.outputs.branch === 'string' && ledger.outputs.branch.length > 0;
}

export async function runRegressionRechecks(
  ledgers: IssueLedger[],
  deps: RecheckDeps,
  options: { intervalMs?: number; untilMs: number; maxCycles?: number }
): Promise<RecheckResult> {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const untilMs = options.untilMs;
  const maxCycles = options.maxCycles ?? Infinity;
  const targets = ledgers.filter(isRecheckTarget);
  const checks: RecheckResult['checks'] = [];
  if (targets.length === 0) return { cycles: 0, checks };

  let cycles = 0;
  while (cycles < maxCycles) {
    if (deps.now() >= untilMs) break;
    if (deps.now() + intervalMs > untilMs) break;
    await deps.sleep(intervalMs);
    cycles += 1;
    for (const ledger of targets) {
      let passed = false;
      try {
        const result = await deps.runSuite(deps.worktreeFor(ledger));
        passed = result.passed;
      } catch {
        passed = false;
      }
      const at = new Date(deps.now()).toISOString();
      checks.push({ issueNumber: ledger.issueNumber, passed, at });
      await deps.log({ actor: 'tests', issue: ledger.issueNumber, event: 'regression_recheck', detail: { passed } });
    }
  }

  return { cycles, checks };
}
