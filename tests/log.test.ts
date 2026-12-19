import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatLogLine, RunLog } from '../src/ledger/log.js';

describe('RunLog', () => {
  it('appends timestamps and persists JSONL', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'proofwatch-log-'));
    const log = new RunLog(join(dir, 'run.jsonl'));
    const entry = await log.append({ actor: 'omega', event: 'resume', issue: 431, cp: 27 });
    expect(entry.ts).toMatch(/T/);
    expect((await log.readAll())[0]).toEqual(entry);
  });

  it('reads all entries in order and tails the end', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'proofwatch-log-'));
    const log = new RunLog(join(dir, 'run.jsonl'));
    await log.append({ actor: 'omega', event: 'start', ts: '2026-12-19T02:00:00.000Z' });
    await log.append({ actor: 'tirion', event: 'fix', ts: '2026-12-19T02:01:00.000Z' });
    await log.append({ actor: 'sonar', event: 'gate', ts: '2026-12-19T02:02:00.000Z' });
    expect((await log.readAll()).map((entry) => entry.actor)).toEqual(['omega', 'tirion', 'sonar']);
    expect((await log.tail(2)).map((entry) => entry.actor)).toEqual(['tirion', 'sonar']);
  });

  it('returns an empty array for a missing file', async () => {
    const log = new RunLog(join(tmpdir(), `missing-${Date.now()}.jsonl`));
    expect(await log.readAll()).toEqual([]);
  });

  it('formats readable log lines', () => {
    const line = formatLogLine({ ts: '2026-12-19T02:14:22.000Z', actor: 'omega', issue: 431, event: 'resume', cp: 27 });
    expect(line).toContain('02:14:22');
    expect(line).toContain('omega');
    expect(line).toContain('#431');
    expect(line).toContain('resume');
    expect(line).toContain('cp 27');
  });

  it('throws on corrupt JSONL with the line number', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'proofwatch-log-'));
    const path = join(dir, 'run.jsonl');
    await writeFile(path, '{\n', 'utf8');
    const log = new RunLog(path);

    await expect(log.readAll()).rejects.toThrow(/line 1/i);
  });

  it('formats readable log lines without issue or cp', () => {
    const line = formatLogLine({ ts: '2026-12-19T02:14:22.000Z', actor: 'omega', event: 'resume' });
    expect(line).toContain('omega');
    expect(line).toContain('resume');
    expect(line).not.toContain('#');
    expect(line).not.toContain('cp ');
  });
});
