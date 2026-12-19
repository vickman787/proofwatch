import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canTransition,
  isTerminal,
  listLedgers,
  loadLedger,
  markNeedsHuman,
  newLedger,
  recordAttempt,
  resumePlan,
  saveLedger,
  transition,
  withOutputs,
  type IssueLedger
} from '../src/ledger/ledger.js';

const base = new Date('2026-12-19T02:14:22.000Z');

function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'proofwatch-ledger-'));
}

function issue(n = 431, title = 'Ledger issue'): IssueLedger {
  return newLedger(n, title, base);
}

describe('ledger', () => {
  it('creates a new ledger with defaults', () => {
    expect(issue()).toEqual({
      issueNumber: 431,
      title: 'Ledger issue',
      state: 'queued',
      checkpoint: 0,
      attempts: { repro: 0, fix: 0, gate: 0 },
      history: [],
      outputs: {},
      createdAt: base.toISOString(),
      updatedAt: base.toISOString()
    });
  });

  it('recognizes terminal states', () => {
    expect(isTerminal('pr_ready')).toBe(true);
    expect(isTerminal('queued')).toBe(false);
  });

  it('accepts the happy path and rejects invalid jumps', () => {
    const path = ['triaged', 'repro_writing', 'repro_verified_failing', 'fix_writing', 'fix_verified_green', 'gate_pending', 'gate_passed', 'pr_ready'] as const;
    let current = issue();
    for (const state of path) current = transition(current, state, undefined, base);
    expect(current.state).toBe('pr_ready');
    expect(canTransition('queued', 'pr_ready')).toBe(false);
    expect(() => transition(issue(), 'pr_ready', undefined, base)).toThrow(/queued.*pr_ready/);
  });

  it('supports side exits and retry loops', () => {
    expect(transition(transition(issue(), 'triaged', undefined, base), 'repro_writing', undefined, base).state).toBe('repro_writing');
    expect(transition(transition(issue(), 'triaged', undefined, base), 'repro_writing', undefined, base)).toEqual(
      expect.objectContaining({ state: 'repro_writing' })
    );
    expect(transition(transition(transition(issue(), 'triaged', undefined, base), 'repro_writing', undefined, base), 'not_reproducible', undefined, base).state).toBe('not_reproducible');
    expect(markNeedsHuman(transition(transition(issue(), 'triaged', undefined, base), 'repro_writing', undefined, base), 'need help', base).needsHumanReason).toBe('need help');
    expect(() =>
      transition(
        transition(transition(transition(transition(issue(), 'triaged', undefined, base), 'repro_writing', undefined, base), 'repro_verified_failing', undefined, base), 'fix_writing', undefined, base),
        'fix_writing',
        undefined,
        base
      )
    ).toThrow(/fix_writing/);
    expect(canTransition('fix_verified_green', 'fix_writing')).toBe(true);
    expect(canTransition('gate_pending', 'fix_writing')).toBe(true);
  });

  it('increments checkpoints for transitions, attempts, and outputs', () => {
    let led = issue();
    led = transition(led, 'triaged', undefined, base);
    led = recordAttempt(led, 'repro', base);
    led = withOutputs(led, { diffHash: 'abc' }, base);
    expect(led.checkpoint).toBe(3);
    expect(led.history.map((h) => h.step)).toEqual(['triaged', 'repro_attempt', 'outputs_saved']);
  });

  it('does not mutate the input ledger', () => {
    const original = issue();
    const next = transition(original, 'triaged', { note: 'ok' }, base);
    expect(original.state).toBe('queued');
    expect(original.checkpoint).toBe(0);
    expect(next).not.toBe(original);
  });

  it('saves and loads round trips without tmp files', async () => {
    const dir = await tempDir();
    let led = issue();
    led = transition(led, 'triaged', undefined, base);
    led = recordAttempt(led, 'repro', base);
    const path = await saveLedger(dir, led);
    expect(path).toBe(join(dir, '431.json'));
    expect(await readdir(dir)).toEqual(['431.json']);
    expect(await loadLedger(dir, 431)).toEqual(led);
    expect(await readFile(path, 'utf8')).toContain('"issueNumber": 431');
    expect((await readdir(dir)).some((name) => name.includes('.tmp'))).toBe(false);
  });

  it('returns null for missing ledgers and errors on corrupt JSON', async () => {
    const dir = await tempDir();
    expect(await loadLedger(dir, 999)).toBeNull();
    await saveLedger(dir, issue());
    await writeFile(join(dir, '12.json'), '{', 'utf8');
    await expect(loadLedger(dir, 12, { attempts: 2, delayMs: 1 })).rejects.toThrow(/12\.json/);
  });

  it('reads a ledger again when a partial write becomes valid JSON', async () => {
    const dir = await tempDir();
    const path = join(dir, '431.json');
    await writeFile(path, '', 'utf8');
    const pending = loadLedger(dir, 431);
    setTimeout(() => { void writeFile(path, `${JSON.stringify(issue())}\n`, 'utf8'); }, 200);
    await expect(pending).resolves.toEqual(issue());
  });

  it('retries on the injectable schedule until the ledger parses', async () => {
    const dir = await tempDir();
    const path = join(dir, '431.json');
    await writeFile(path, '{"issueNumber": 4', 'utf8');
    const sleeps: number[] = [];
    const pending = loadLedger(dir, 431, {
      attempts: 3,
      delayMs: 25,
      sleep: async (ms) => {
        sleeps.push(ms);
        if (sleeps.length === 2) await writeFile(path, `${JSON.stringify(issue())}\n`, 'utf8');
      }
    });
    await expect(pending).resolves.toMatchObject({ issueNumber: 431 });
    expect(sleeps).toEqual([25, 25]);
  });

  it('throws once every retry is spent on JSON that never parses', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, '12.json'), '{"issueNumber":', 'utf8');
    const sleeps: number[] = [];
    const sleep = async (ms: number): Promise<void> => { sleeps.push(ms); };
    await expect(loadLedger(dir, 12, { attempts: 5, delayMs: 25, sleep })).rejects.toThrow(/Invalid JSON in ledger file .*12\.json/);
    expect(sleeps).toEqual([25, 25, 25, 25]);
    // A zero attempt budget is clamped to one read, so a corrupt file still fails.
    await expect(loadLedger(dir, 12, { attempts: 0, delayMs: 0, sleep })).rejects.toThrow(/12\.json/);
  });

  it('never waits for a complete ledger or a missing one', async () => {
    const dir = await tempDir();
    await saveLedger(dir, issue());
    const sleeps: number[] = [];
    const options = { sleep: async (ms: number): Promise<void> => { sleeps.push(ms); } };
    expect(await loadLedger(dir, 431, options)).toEqual(issue());
    expect(await loadLedger(dir, 999, options)).toBeNull();
    expect(sleeps).toEqual([]);
  });

  it('lists ledgers sorted and ignores tmp files', async () => {
    const dir = await tempDir();
    await saveLedger(dir, issue(20, 'b'));
    await saveLedger(dir, issue(3, 'a'));
    await writeFile(join(dir, '7.json.tmp-123-9'), '{}', 'utf8');
    expect((await listLedgers(dir)).map((l) => l.issueNumber)).toEqual([3, 20]);
  });

  it('rejects marking terminal ledgers as needs human', () => {
    expect(() => markNeedsHuman(transition(issue(), 'triaged', undefined, base), 'help', base)).not.toThrow();
    const terminal = transition(
      transition(
        transition(
          transition(transition(transition(transition(issue(3), 'triaged', undefined, base), 'repro_writing', undefined, base), 'repro_verified_failing', undefined, base), 'fix_writing', undefined, base),
          'fix_verified_green',
          undefined,
          base
        ),
        'gate_pending',
        undefined,
        base
      ),
      'gate_passed',
      undefined,
      base
    );
    expect(() => markNeedsHuman(transition(terminal, 'pr_ready', undefined, base), 'help', base)).toThrow(/terminal issue 3/i);
  });

  it('rejects transitions from terminal states', () => {
    expect(canTransition('pr_ready', 'queued')).toBe(false);
    expect(canTransition('not_reproducible', 'queued')).toBe(false);
    expect(canTransition('needs_human', 'queued')).toBe(false);
  });

  it('returns an empty list for a missing ledger directory', async () => {
    expect(await listLedgers(join(tmpdir(), `missing-${Date.now()}`))).toEqual([]);
  });

  it('splits terminal and in-flight ledgers for resume', () => {
    const inFlight = transition(transition(issue(2), 'triaged', undefined, base), 'repro_writing', undefined, base);
    const terminal = transition(
      transition(
        transition(
          transition(transition(transition(transition(issue(3), 'triaged', undefined, base), 'repro_writing', undefined, base), 'repro_verified_failing', undefined, base), 'fix_writing', undefined, base),
          'fix_verified_green',
          undefined,
          base
        ),
        'gate_pending',
        undefined,
        base
      ),
      'gate_passed',
      undefined,
      base
    );
    const ledgers = [issue(1), inFlight, transition(terminal, 'pr_ready', undefined, base)];
    const plan = resumePlan(ledgers);
    expect(plan.skip.map((l) => l.issueNumber)).toEqual([3]);
    expect(plan.resume.map((l) => l.issueNumber)).toEqual([1, 2]);
  });
});


