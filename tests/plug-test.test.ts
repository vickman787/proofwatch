import { readFile } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runPlugTest, runFixtureShift } from '../src/shift/plugTest.js';

async function tempRoot() {
  return mkdtemp(join(tmpdir(), 'proofwatch-plug-'));
}

describe('plug test', () => {
  it('runs the fixture evidence check', async () => {
    const result = await runPlugTest({ rootDir: await tempRoot() });
    expect(result.pass).toBe(true);
    expect(result.evidence.join('\n')).toContain('PLUG TEST PASS');
    expect(result.evidence.join('\n')).toContain('pr creates===1');
  }, 30000);

  it('resumes idempotently with a single PR creation', async () => {
    const rootDir = await tempRoot();
    await runFixtureShift(rootDir);
    await runFixtureShift(rootDir);
    const attempts = JSON.parse(await readFile(join(rootDir, 'pr-attempts.json'), 'utf8')) as { creates: number };
    const ledger = JSON.parse(await readFile(join(rootDir, '.proofwatch/ledger/431.json'), 'utf8')) as { state: string };
    expect(attempts.creates).toBe(1);
    expect(ledger.state).toBe('pr_ready');
  }, 30000);
});
