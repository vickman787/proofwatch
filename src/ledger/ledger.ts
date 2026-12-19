import { mkdir, readFile, readdir, rename, rm, writeFile, open } from 'node:fs/promises';
import { join } from 'node:path';

export type IssueState =
  | 'queued'
  | 'triaged'
  | 'repro_writing'
  | 'repro_verified_failing'
  | 'fix_writing'
  | 'fix_verified_green'
  | 'gate_pending'
  | 'gate_passed'
  | 'pr_ready'
  | 'not_reproducible'
  | 'needs_human';

export const ISSUE_STATES = [
  'queued',
  'triaged',
  'repro_writing',
  'repro_verified_failing',
  'fix_writing',
  'fix_verified_green',
  'gate_pending',
  'gate_passed',
  'pr_ready',
  'not_reproducible',
  'needs_human'
] as const satisfies readonly IssueState[];

export const TERMINAL_STATES = ['pr_ready', 'not_reproducible', 'needs_human'] as const satisfies readonly IssueState[];

const TERMINAL_STATE_SET = new Set<IssueState>(TERMINAL_STATES);
const REPRO_ATTEMPT_STATES = new Set<IssueState>(['repro_writing']);
const FIX_ATTEMPT_STATES = new Set<IssueState>(['fix_writing', 'fix_verified_green']);
const GATE_ATTEMPT_STATES = new Set<IssueState>(['gate_pending']);

export function isTerminal(state: IssueState): boolean {
  return TERMINAL_STATE_SET.has(state);
}

export interface StepRecord {
  checkpoint: number;
  step: string;
  state: IssueState;
  startedAt: string;
  finishedAt?: string;
  attempt: number;
  detail?: Record<string, unknown>;
}

export interface IssueOutputs {
  testPath?: string;
  failingOutput?: string;
  passingOutput?: string;
  diffHash?: string;
  branch?: string;
  prNumber?: number;
  prUrl?: string;
  gateStatus?: string;
  questionDraft?: string;
  sonarFindings?: string;
  insertions?: number;
  deletions?: number;
  filesChanged?: number;
}

export interface IssueLedger {
  issueNumber: number;
  title: string;
  state: IssueState;
  checkpoint: number;
  attempts: { repro: number; fix: number; gate: number };
  history: StepRecord[];
  outputs: IssueOutputs;
  needsHumanReason?: string;
  createdAt: string;
  updatedAt: string;
}

function iso(now: Date): string {
  return now.toISOString();
}

function cloneLedger(ledger: IssueLedger): IssueLedger {
  return structuredClone(ledger);
}

function currentAttempt(ledger: IssueLedger, state: IssueState): number {
  if (REPRO_ATTEMPT_STATES.has(state)) return ledger.attempts.repro;
  if (FIX_ATTEMPT_STATES.has(state)) return ledger.attempts.fix;
  if (GATE_ATTEMPT_STATES.has(state)) return ledger.attempts.gate;
  return 0;
}

export function newLedger(issueNumber: number, title: string, now = new Date()): IssueLedger {
  const ts = iso(now);
  return {
    issueNumber,
    title,
    state: 'queued',
    checkpoint: 0,
    attempts: { repro: 0, fix: 0, gate: 0 },
    history: [],
    outputs: {},
    createdAt: ts,
    updatedAt: ts
  };
}

export function canTransition(from: IssueState, to: IssueState): boolean {
  if (from === to) return false;
  if (isTerminal(from)) return false;
  if (to === 'needs_human') return true;
  if (from === 'repro_writing' && to === 'not_reproducible') return true;
  const allowed: Record<IssueState, readonly IssueState[]> = {
    queued: ['triaged'],
    triaged: ['repro_writing'],
    repro_writing: ['repro_verified_failing'],
    repro_verified_failing: ['fix_writing'],
    fix_writing: ['fix_verified_green'],
    fix_verified_green: ['gate_pending', 'fix_writing'],
    gate_pending: ['gate_passed', 'fix_writing'],
    gate_passed: ['pr_ready'],
    pr_ready: [],
    not_reproducible: [],
    needs_human: []
  };
  return allowed[from].includes(to);
}

export function transition(ledger: IssueLedger, to: IssueState, detail?: Record<string, unknown>, now = new Date()): IssueLedger {
  if (!canTransition(ledger.state, to)) {
    throw new Error(`Invalid transition from ${ledger.state} to ${to}`);
  }
  const next = cloneLedger(ledger);
  next.checkpoint += 1;
  next.state = to;
  next.updatedAt = iso(now);
  next.history.push({
    checkpoint: next.checkpoint,
    step: to,
    state: to,
    startedAt: next.updatedAt,
    finishedAt: next.updatedAt,
    attempt: currentAttempt(next, to),
    ...(detail ? { detail } : {})
  });
  return next;
}

export function recordAttempt(ledger: IssueLedger, kind: 'repro' | 'fix' | 'gate', now = new Date()): IssueLedger {
  const next = cloneLedger(ledger);
  next.checkpoint += 1;
  next.attempts[kind] += 1;
  next.updatedAt = iso(now);
  next.history.push({
    checkpoint: next.checkpoint,
    step: `${kind}_attempt`,
    state: next.state,
    startedAt: next.updatedAt,
    finishedAt: next.updatedAt,
    attempt: next.attempts[kind]
  });
  return next;
}

export function withOutputs(ledger: IssueLedger, outputs: Partial<IssueOutputs>, now = new Date()): IssueLedger {
  const next = cloneLedger(ledger);
  next.checkpoint += 1;
  next.outputs = { ...next.outputs, ...outputs };
  next.updatedAt = iso(now);
  next.history.push({
    checkpoint: next.checkpoint,
    step: 'outputs_saved',
    state: next.state,
    startedAt: next.updatedAt,
    finishedAt: next.updatedAt,
    attempt: 0,
    detail: outputs as Record<string, unknown>
  });
  return next;
}

export function markNeedsHuman(ledger: IssueLedger, reason: string, now = new Date()): IssueLedger {
  if (isTerminal(ledger.state)) {
    throw new Error(`Cannot mark terminal issue ${ledger.issueNumber} as needs_human from ${ledger.state}`);
  }
  const next = transition(ledger, 'needs_human', { reason }, now);
  next.needsHumanReason = reason;
  return next;
}

/**
 * Reopens a needs_human issue for a retry: a fix that already verified green resumes at
 * fix_verified_green, anything else starts over from queued. Only the fix attempt budget is
 * cleared, and the history entry records that this reopen was a retry.
 */
export function resetForRetry(ledger: IssueLedger, now = new Date()): IssueLedger {
  if (ledger.state !== 'needs_human') {
    throw new Error(`Cannot retry issue ${ledger.issueNumber} from ${ledger.state}`);
  }
  const verified = Boolean(ledger.outputs.testPath && ledger.outputs.passingOutput);
  const next = cloneLedger(ledger);
  next.state = verified ? 'fix_verified_green' : 'queued';
  next.attempts = { ...next.attempts, fix: 0 };
  next.checkpoint += 1;
  next.updatedAt = iso(now);
  delete next.needsHumanReason;
  next.history.push({
    checkpoint: next.checkpoint,
    step: 'retry',
    state: next.state,
    startedAt: next.updatedAt,
    finishedAt: next.updatedAt,
    attempt: currentAttempt(next, next.state),
    detail: {
      retry: true,
      from: ledger.state,
      to: next.state,
      ...(ledger.needsHumanReason ? { reason: ledger.needsHumanReason } : {})
    }
  });
  return next;
}

async function fsyncDir(path: string): Promise<void> {
  try {
    const handle = await open(path, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // best-effort
  }
}

export async function saveLedger(dir: string, ledger: IssueLedger): Promise<string> {
  await mkdir(dir, { recursive: true });
  const finalPath = join(dir, `${ledger.issueNumber}.json`);
  const tmpPath = `${finalPath}.tmp-${process.pid}-${ledger.checkpoint}`;
  const fh = await open(tmpPath, 'w');
  try {
    await fh.writeFile(`${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    await fh.sync();
  } finally {
    await fh.close();
  }
  await rename(tmpPath, finalPath);
  await fsyncDir(dir);
  return finalPath;
}

/** Default retry budget for a ledger read, in attempts and delay between attempts. */
export const LOAD_LEDGER_ATTEMPTS = 10;
export const LOAD_LEDGER_RETRY_MS = 100;

export interface LoadLedgerOptions {
  /** Total read attempts, the first one included. */
  attempts?: number;
  /** Delay between two attempts, in milliseconds. */
  delayMs?: number;
  /** Injectable wait, so tests never spend the real retry budget. */
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise<void>((resolveSleep) => { setTimeout(resolveSleep, ms); });
}

/**
 * Reads one issue ledger. A writer that is not atomic (a fixture, or an older plain `writeFile`)
 * can expose an empty or half-written file for a moment, so an unparseable read is retried a few
 * times before it becomes an error; a file that never parses still throws the parse error.
 */
export async function loadLedger(dir: string, issueNumber: number, options: LoadLedgerOptions = {}): Promise<IssueLedger | null> {
  const path = join(dir, `${issueNumber}.json`);
  const attempts = Math.max(1, Math.trunc(options.attempts ?? LOAD_LEDGER_ATTEMPTS));
  const delayMs = Math.max(0, options.delayMs ?? LOAD_LEDGER_RETRY_MS);
  const sleep = options.sleep ?? defaultSleep;
  let lastError: SyntaxError | undefined;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let contents: string;
    try {
      contents = await readFile(path, 'utf8');
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    try {
      return JSON.parse(contents) as IssueLedger;
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      lastError = error;
      if (attempt < attempts) await sleep(delayMs);
    }
  }
  throw new Error(`Invalid JSON in ledger file ${path}: ${lastError?.message ?? 'unknown parse error'}`);
}

export async function listLedgers(dir: string): Promise<IssueLedger[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const ledgers = await Promise.all(
      entries
        .filter((entry) => entry.isFile() && /^\d+\.json$/.test(entry.name))
        .map(async (entry) => loadLedger(dir, Number(entry.name.replace(/\.json$/, ''))))
    );
    return ledgers.filter((ledger): ledger is IssueLedger => ledger !== null).sort((a, b) => a.issueNumber - b.issueNumber);
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export function resumePlan(ledgers: IssueLedger[]): { skip: IssueLedger[]; resume: IssueLedger[] } {
  return ledgers.reduce(
    (acc, ledger) => {
      (isTerminal(ledger.state) ? acc.skip : acc.resume).push(ledger);
      return acc;
    },
    { skip: [] as IssueLedger[], resume: [] as IssueLedger[] }
  );
}
