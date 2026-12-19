import { mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createProofwatchCrew, omegaModelSpec, resolveOmegaModel, runShiftDurably } from '../src/crew/omega.js';

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'proofwatch-omega-'));
}

describe('crew omega wiring', () => {
  it('resolves the omega model from env or default', () => {
    expect(resolveOmegaModel({ PROOFWATCH_OMEGA_MODEL: '  openai:gpt-6-luna  ' })).toBe('openai:gpt-6-luna');
    expect(resolveOmegaModel({ PROOFWATCH_OMEGA_MODEL: '   ' })).toBe('gpt-6-luna');
    expect(resolveOmegaModel({})).toBe('gpt-6-luna');
  });

  it('normalizes omega model specs', () => {
    expect(omegaModelSpec('gpt-6-luna')).toBe('openai:gpt-6-luna');
    expect(omegaModelSpec('openai:gpt-6-luna')).toBe('openai:gpt-6-luna');
  });

  it('creates the five agents and crew wiring with echo model', () => {
    const stages = {
      scout: vi.fn(async () => 'scout'),
      processQueue: vi.fn(async () => 'queue'),
      gateSummary: vi.fn(async () => 'gate'),
      report: vi.fn(async () => 'report'),
    };

    const { app, crew, agentIds, tools } = createProofwatchCrew(stages, { model: 'echo', provider: { id: 'echo' } });

    expect(agentIds).toEqual(['scout', 'reproducer', 'fixer', 'gatekeeper', 'reporter']);
    for (const id of agentIds) {
      expect(app.getAgent(id)).toBeTruthy();
    }
    expect(tools).toHaveProperty('scout');
    expect(tools).toHaveProperty('reproduce');
    expect(tools).toHaveProperty('fix');
    expect(tools).toHaveProperty('gate');
    expect(tools).toHaveProperty('report');
    expect(crew).toBeTruthy();
  });

  it('runs the queued stage once through the reproduce and fix tools', async () => {
    const stages = {
      scout: vi.fn(async () => 'scout'),
      processQueue: vi.fn(async () => 'queue'),
      gateSummary: vi.fn(async () => 'gate'),
      report: vi.fn(async () => 'report'),
    };

    const { tools } = createProofwatchCrew(stages, { model: 'echo', provider: { id: 'echo' } });
    await (tools.reproduce as { execute: () => Promise<unknown> }).execute();
    await (tools.fix as { execute: () => Promise<unknown> }).execute();

    expect(stages.processQueue).toHaveBeenCalledTimes(1);
  });

  it('creates a durable run store and returns a dispatched count', async () => {
    const dir = tempDir();
    const storePath = join(dir, 'runs.json');
    const stages = {
      scout: vi.fn(async () => 'scout'),
      processQueue: vi.fn(async () => 'queue'),
      gateSummary: vi.fn(async () => 'gate'),
      report: vi.fn(async () => 'report'),
    };

    try {
      mkdirSync(join(dir, '.omega'), { recursive: true });
      const result = await runShiftDurably(stages, { storePath, shiftId: 'shift-1', model: 'echo', provider: { id: 'echo' } });
      expect(result.dispatched).toBeGreaterThanOrEqual(0);
      expect(readFileSync(storePath, 'utf8')).toContain('durable-runs');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
