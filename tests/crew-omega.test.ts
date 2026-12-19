import { mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ChatCompletionsCompatibleProvider } from '@future-agi/omega-core';
import {
  createProofwatchCrew,
  DEFAULT_OMEGA_FORTYTWO_BASE_URL,
  DEFAULT_OMEGA_FORTYTWO_MODEL,
  omegaModelSpec,
  resolveOmegaModel,
  resolveOmegaProviderConfig,
  runShiftDurably,
} from '../src/crew/omega.js';

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'proofwatch-omega-'));
}

/** The tools each agent actually offers; anything else the runtime adds is not a stage. */
const STAGE_TOOL_NAMES = ['scout', 'reproduce', 'fix', 'gate', 'report'] as const;

interface MockModelRequest {
  messages: { role: string }[];
  tools: { name: string }[];
}

interface MockModelResponse {
  content: string;
  toolCalls?: { id: string; name: string; arguments: Record<string, unknown> }[];
}

interface MockProvider {
  id: string;
  supports: string[];
  generate(request: MockModelRequest): Promise<MockModelResponse>;
}

/** A provider that calls the stage tool it is offered, then answers once the tool result is back. */
function toolCallingProvider(seen?: { offeredTools: string[][] }): MockProvider {
  return {
    id: 'mock-tools',
    supports: ['text'],
    async generate(request) {
      const last = request.messages[request.messages.length - 1];
      if (last?.role === 'tool') return { content: 'done' };
      const offered = request.tools ?? [];
      seen?.offeredTools.push(offered.map((entry) => entry.name));
      const stageTool = offered.find((entry) => (STAGE_TOOL_NAMES as readonly string[]).includes(entry.name)) ?? offered[0];
      if (!stageTool) return { content: 'no tools' };
      return { content: '', toolCalls: [{ id: 'call-1', name: stageTool.name, arguments: {} }] };
    },
  };
}

/** A provider that never calls a tool: the shift would be a silent no-op. */
function nonToolCallingProvider(): MockProvider {
  return {
    id: 'mock-tools',
    supports: ['text'],
    async generate() {
      return { content: 'no tools' };
    },
  };
}

function stubbedStages(order: string[]) {
  return {
    scout: vi.fn(async () => { order.push('scout'); return 'scout'; }),
    processQueue: vi.fn(async () => { order.push('processQueue'); return 'queue'; }),
    gateSummary: vi.fn(async () => { order.push('gateSummary'); return 'gate'; }),
    report: vi.fn(async () => { order.push('report'); return 'report'; }),
  };
}

describe('crew omega wiring', () => {
  it('resolves the omega model from env or default', () => {
    expect(resolveOmegaModel({ PROOFWATCH_OMEGA_MODEL: '  openai:gpt-6-luna  ' })).toBe('openai:gpt-6-luna');
    expect(resolveOmegaModel({ PROOFWATCH_OMEGA_MODEL: '   ' })).toBe(DEFAULT_OMEGA_FORTYTWO_MODEL);
    expect(resolveOmegaModel({})).toBe('deepseek/deepseek-v4.1-flash-1017');
  });

  it('normalizes omega model specs', () => {
    expect(omegaModelSpec('deepseek/deepseek-v4.1-flash-1017')).toBe('fortytwo:deepseek/deepseek-v4.1-flash-1017');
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

  it('runs every stage once and in order through the crew kickoff', async () => {
    const dir = tempDir();
    const storePath = join(dir, 'runs.json');
    const order: string[] = [];
    const stages = stubbedStages(order);
    const seen = { offeredTools: [] as string[][] };

    try {
      mkdirSync(join(dir, '.omega'), { recursive: true });
      const result = await runShiftDurably(stages, { storePath, shiftId: 'shift-order', model: 'mock-tools', provider: toolCallingProvider(seen) });

      expect(order).toEqual(['scout', 'processQueue', 'gateSummary', 'report']);
      expect(stages.scout).toHaveBeenCalledTimes(1);
      expect(stages.processQueue).toHaveBeenCalledTimes(1);
      expect(stages.gateSummary).toHaveBeenCalledTimes(1);
      expect(stages.report).toHaveBeenCalledTimes(1);
      expect(seen.offeredTools.length).toBeGreaterThan(0);
      expect(result.dispatched).toBeGreaterThanOrEqual(0);
      const tasks = (result.results as { tasks: { id: string }[] }).tasks;
      expect(tasks.map((task) => task.id)).toEqual(['scout', 'reproducer', 'fixer', 'gatekeeper', 'reporter']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a kickoff that never runs a stage', async () => {
    const dir = tempDir();
    const storePath = join(dir, 'runs.json');
    const order: string[] = [];
    const stages = stubbedStages(order);

    try {
      mkdirSync(join(dir, '.omega'), { recursive: true });
      await expect(
        runShiftDurably(stages, { storePath, shiftId: 'shift-noop', model: 'mock-tools', provider: nonToolCallingProvider() }),
      ).rejects.toThrow(/Omega crew finished without running stage\(s\): .*scout/);
      expect(order).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects naming a failed stage and still attempts the report', async () => {
    const dir = tempDir();
    const storePath = join(dir, 'runs.json');
    const order: string[] = [];
    const stages = {
      scout: vi.fn(async () => { order.push('scout'); return 'scout'; }),
      processQueue: vi.fn(async () => {
        order.push('processQueue');
        throw new Error('git commit failed: Author identity unknown');
      }),
      gateSummary: vi.fn(async () => { order.push('gateSummary'); return 'gate'; }),
      report: vi.fn(async () => { order.push('report'); return 'report'; }),
    };

    try {
      mkdirSync(join(dir, '.omega'), { recursive: true });
      await expect(
        runShiftDurably(stages, { storePath, shiftId: 'shift-stage-error', model: 'mock-tools', provider: toolCallingProvider() }),
      ).rejects.toThrow(/Omega crew stage\(s\) failed: processQueue failed: git commit failed: Author identity unknown/);
      expect(stages.scout).toHaveBeenCalledTimes(1);
      expect(stages.processQueue).toHaveBeenCalledTimes(1);
      expect(stages.report).toHaveBeenCalledTimes(1);
      expect(order).toContain('report');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates a durable run store and returns a dispatched count', async () => {
    const dir = tempDir();
    const storePath = join(dir, 'runs.json');
    const order: string[] = [];
    const stages = stubbedStages(order);

    try {
      mkdirSync(join(dir, '.omega'), { recursive: true });
      const result = await runShiftDurably(stages, { storePath, shiftId: 'shift-1', model: 'mock-tools', provider: toolCallingProvider() });
      expect(result.dispatched).toBeGreaterThanOrEqual(0);
      expect(readFileSync(storePath, 'utf8')).toContain('durable-runs');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('omega provider resolution', () => {
  it('defaults to the FortyTwo DeepSeek route', () => {
    expect(resolveOmegaProviderConfig({ FORTYTWO_API_KEY: 'test-key' })).toEqual({
      kind: 'chat-completions',
      id: 'fortytwo:deepseek/deepseek-v4.1-flash-1017',
      model: 'deepseek/deepseek-v4.1-flash-1017',
      baseUrl: 'https://api.fortytwo.network/v1',
      apiKey: 'test-key',
      keyEnv: 'FORTYTWO_API_KEY',
    });
  });

  it('honors a base URL override and a custom key variable', () => {
    expect(
      resolveOmegaProviderConfig({
        PROOFWATCH_OMEGA_BASE_URL: 'https://gateway.example/v1/',
        PROOFWATCH_OMEGA_MODEL: 'deepseek/deepseek-v4.1-flash-1017',
        PROOFWATCH_OMEGA_API_KEY_ENV: 'PROOFWATCH_OMEGA_KEY',
        PROOFWATCH_OMEGA_KEY: 'gateway-key',
        FORTYTWO_API_KEY: 'unused-key',
      }),
    ).toEqual({
      kind: 'chat-completions',
      id: 'openai-compatible:deepseek/deepseek-v4.1-flash-1017',
      model: 'deepseek/deepseek-v4.1-flash-1017',
      baseUrl: 'https://gateway.example/v1',
      apiKey: 'gateway-key',
      keyEnv: 'PROOFWATCH_OMEGA_KEY',
    });
  });

  it('treats a bare model as a FortyTwo wire model, not OpenAI', () => {
    expect(
      resolveOmegaProviderConfig({
        PROOFWATCH_OMEGA_MODEL: 'deepseek/deepseek-v4.1-reasoning',
        FORTYTWO_API_KEY: 'test-key',
      }),
    ).toMatchObject({
      kind: 'chat-completions',
      id: 'fortytwo:deepseek/deepseek-v4.1-reasoning',
      model: 'deepseek/deepseek-v4.1-reasoning',
      baseUrl: DEFAULT_OMEGA_FORTYTWO_BASE_URL,
    });
  });

  it('keeps the explicit OpenAI route for a vendor-prefixed model', () => {
    expect(resolveOmegaProviderConfig({ PROOFWATCH_OMEGA_MODEL: 'openai:gpt-6-luna' })).toEqual({
      kind: 'model-spec',
      spec: 'openai:gpt-6-luna',
    });
  });

  it('names the missing key variable, never a key value', () => {
    expect(() => resolveOmegaProviderConfig({})).toThrow(/FORTYTWO_API_KEY/);
    expect(() => resolveOmegaProviderConfig({ PROOFWATCH_OMEGA_API_KEY_ENV: 'PROOFWATCH_OMEGA_KEY' })).toThrow(
      /PROOFWATCH_OMEGA_KEY/,
    );
    expect(() => resolveOmegaProviderConfig({ FORTYTWO_API_KEY: '   ' })).toThrow(/FORTYTWO_API_KEY/);
  });

  it('builds the FortyTwo provider offline, exposing its id and wire model', () => {
    const config = resolveOmegaProviderConfig({ FORTYTWO_API_KEY: 'test-key' });
    if (config.kind !== 'chat-completions') throw new Error('expected the default FortyTwo route');

    const provider = new ChatCompletionsCompatibleProvider({
      id: config.id,
      model: config.model,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
    });

    // Constructing a provider sends nothing; only generate/stream would reach the network.
    expect(provider.id).toBe('fortytwo:deepseek/deepseek-v4.1-flash-1017');
    expect(provider.requestModel).toBe('deepseek/deepseek-v4.1-flash-1017');
  });

  it('builds the crew on FortyTwo by default without calling the API', () => {
    const stages = stubbedStages([]);
    try {
      vi.stubEnv('PROOFWATCH_OMEGA_MODEL', '');
      vi.stubEnv('PROOFWATCH_OMEGA_BASE_URL', '');
      vi.stubEnv('PROOFWATCH_OMEGA_API_KEY_ENV', '');
      vi.stubEnv('FORTYTWO_API_KEY', 'test-key');

      const { app, crew, agentIds } = createProofwatchCrew(stages);

      expect(agentIds).toHaveLength(5);
      expect(app.getAgent('scout')).toBeTruthy();
      expect(crew).toBeTruthy();
      expect(stages.scout).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses a default crew with no key, naming the variable', () => {
    const stages = stubbedStages([]);
    try {
      vi.stubEnv('PROOFWATCH_OMEGA_MODEL', '');
      vi.stubEnv('PROOFWATCH_OMEGA_BASE_URL', '');
      vi.stubEnv('PROOFWATCH_OMEGA_API_KEY_ENV', '');
      vi.stubEnv('FORTYTWO_API_KEY', '');

      expect(() => createProofwatchCrew(stages)).toThrow(/FORTYTWO_API_KEY/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
