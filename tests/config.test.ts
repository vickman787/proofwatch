import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig, parseConfig } from '../src/config.js';

describe('parseConfig', () => {
  it('applies defaults when only required fields are provided', () => {
    const config = parseConfig({
      forkRepo: 'owner/repo',
      sonarProjectKey: 'target-key'
    });

    expect(config).toEqual({
      forkRepo: 'owner/repo',
      issueLabel: 'bug',
      maxIssuesPerNight: 15,
      spendCapUsd: 20,
      reportBy: '06:00',
      sonarProjectKey: 'target-key',
      model: 'fortytwo:deepseek/deepseek-v4.1-flash-1017',
      tirionModel: 'gpt-5.4-mini',
      tirionBinary: 'tirion',
      ledgerDir: '.proofwatch/ledger',
      logDir: 'logs'
    });
  });

  it('keeps explicit values', () => {
    const config = parseConfig({
      forkRepo: 'acme/proofwatch',
      issueLabel: 'triage',
      maxIssuesPerNight: 7,
      spendCapUsd: 12.5,
      reportBy: '23:15',
      sonarProjectKey: 'acme-key',
      model: 'openai:gpt-4.1',
      tirionModel: 'custom-model',
      ledgerDir: 'state/ledger',
      logDir: 'runtime/logs'
    });

    expect(config).toEqual({
      forkRepo: 'acme/proofwatch',
      issueLabel: 'triage',
      maxIssuesPerNight: 7,
      spendCapUsd: 12.5,
      reportBy: '23:15',
      sonarProjectKey: 'acme-key',
      model: 'openai:gpt-4.1',
      tirionModel: 'custom-model',
      tirionBinary: 'tirion',
      ledgerDir: 'state/ledger',
      logDir: 'runtime/logs'
    });
  });

  it('rejects invalid forkRepo values', () => {
    expect(() =>
      parseConfig({
        forkRepo: 'invalid',
        sonarProjectKey: 'key'
      })
    ).toThrow(/forkRepo/);
  });

  it('requires spendCapUsd to be positive', () => {
    expect(() =>
      parseConfig({
        forkRepo: 'owner/repo',
        sonarProjectKey: 'key',
        spendCapUsd: 0
      })
    ).toThrow(/spendCapUsd/);
  });

  it('enforces maxIssuesPerNight bounds', () => {
    expect(() =>
      parseConfig({
        forkRepo: 'owner/repo',
        sonarProjectKey: 'key',
        maxIssuesPerNight: 0
      })
    ).toThrow(/maxIssuesPerNight/);

    expect(() =>
      parseConfig({
        forkRepo: 'owner/repo',
        sonarProjectKey: 'key',
        maxIssuesPerNight: 51
      })
    ).toThrow(/maxIssuesPerNight/);
  });

  it('rejects invalid reportBy values', () => {
    expect(() =>
      parseConfig({
        forkRepo: 'owner/repo',
        sonarProjectKey: 'key',
        reportBy: '25:00'
      })
    ).toThrow(/reportBy/);

    expect(() =>
      parseConfig({
        forkRepo: 'owner/repo',
        sonarProjectKey: 'key',
        reportBy: '6pm'
      })
    ).toThrow(/reportBy/);
  });
});

describe('loadConfig', () => {
  it('reads a temp file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'proofwatch-'));
    const path = join(dir, 'proofwatch.config.json');
    const file = {
      forkRepo: 'owner/repo',
      sonarProjectKey: 'key'
    };

    await writeFile(path, JSON.stringify(file), 'utf8');

    const config = await loadConfig(path);
    expect(config.forkRepo).toBe('owner/repo');
    expect(config.sonarProjectKey).toBe('key');
    expect(config.issueLabel).toBe('bug');
  });

  it('reports missing files with the path name', async () => {
    const missing = join(tmpdir(), `missing-${Date.now()}.json`);

    await expect(loadConfig(missing)).rejects.toThrow(missing);
  });

  it('reports non-enoent read errors as-is for a directory path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'proofwatch-'));
    await expect(loadConfig(dir)).rejects.toBeInstanceOf(Error);
  });

  it('reports invalid JSON with the path name', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'proofwatch-'));
    const path = join(dir, 'broken.json');
    await writeFile(path, '{', 'utf8');

    await expect(loadConfig(path)).rejects.toThrow(path);
  });
});
