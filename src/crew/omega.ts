import { mkdirSync } from 'node:fs';

import {
  agent,
  createOmega,
  createProviderFromModel,
  defineCrew,
  tool,
  DurableRunController,
  DurableRunWorker,
  FileDurableRunStore,
} from '@future-agi/omega-core';

export interface ShiftStages {
  scout(): Promise<unknown>;
  processQueue(): Promise<unknown>;
  gateSummary(): Promise<unknown>;
  report(): Promise<unknown>;
}

export function resolveOmegaModel(env: { PROOFWATCH_OMEGA_MODEL?: string | undefined }): string {
  const value = env.PROOFWATCH_OMEGA_MODEL?.trim();
  return value ? value : 'gpt-6-luna';
}

export function omegaModelSpec(model: string): string {
  return model.includes(':') ? model : `openai:${model}`;
}

export function createProofwatchCrew(
  stages: ShiftStages,
  options?: { model?: string; provider?: unknown },
): { app: ReturnType<typeof createOmega>; crew: ReturnType<typeof defineCrew>; agentIds: readonly string[]; tools: Record<string, unknown> } {
  const model = options?.model ?? resolveOmegaModel(process.env);
  const providerSpec = omegaModelSpec(model);
  const provider = options?.provider ?? createProviderFromModel(providerSpec);
  const agentModel = options?.provider ? model : providerSpec;
  const agentIds = ['scout', 'reproducer', 'fixer', 'gatekeeper', 'reporter'] as const;

  let queuedOnce: Promise<unknown> | null = null;
  const runQueuedOnce = async (): Promise<unknown> => {
    if (!queuedOnce) queuedOnce = stages.processQueue();
    return queuedOnce;
  };

  const tools = {
    scout: tool({ name: 'scout', description: 'Run the scouting stage.', inputSchema: {}, execute: async () => stages.scout() as never }),
    reproduce: tool({ name: 'reproduce', description: 'Run the reproduction and fix queue stage once.', inputSchema: {}, execute: async () => runQueuedOnce() as never }),
    fix: tool({ name: 'fix', description: 'Run the reproduction and fix queue stage once.', inputSchema: {}, execute: async () => runQueuedOnce() as never }),
    gate: tool({ name: 'gate', description: 'Summarize the gate decision.', inputSchema: {}, execute: async () => stages.gateSummary() as never }),
    report: tool({ name: 'report', description: 'Draft the report.', inputSchema: {}, execute: async () => stages.report() as never }),
  } as const;

  const app = createOmega({
    providers: [provider as never],
    agents: [
      agent({ id: 'scout', name: 'scout', instructions: 'Scout first. Never fix without a failing test. Fork only. Draft PRs only.', model: agentModel, tools: [tools.scout] }),
      agent({ id: 'reproducer', name: 'reproducer', instructions: 'Reproduce the bug with a failing test before any fix. Fork only. Draft PRs only.', model: agentModel, tools: [tools.reproduce] }),
      agent({ id: 'fixer', name: 'fixer', instructions: 'Fix only after a failing test exists. Fork only. Draft PRs only.', model: agentModel, tools: [tools.fix] }),
      agent({ id: 'gatekeeper', name: 'gatekeeper', instructions: 'Sonar gate decides. Do not override the gate.', model: agentModel, tools: [tools.gate] }),
      agent({ id: 'reporter', name: 'reporter', instructions: 'Report the ledger truthfully. Draft PRs only.', model: agentModel, tools: [tools.report] }),
    ],
  });

  const crew = defineCrew({
    app,
    tasks: [
      { id: 'scout', agent: 'scout', description: 'Scout the issue.', expectedOutput: 'scout complete' },
      { id: 'reproducer', agent: 'reproducer', description: 'Reproduce the bug.', expectedOutput: 'reproduction complete', context: ['scout'] },
      { id: 'fixer', agent: 'fixer', description: 'Fix the bug.', expectedOutput: 'fix complete', context: ['reproducer'] },
      { id: 'gatekeeper', agent: 'gatekeeper', description: 'Check the gate.', expectedOutput: 'gate complete', context: ['fixer'] },
      { id: 'reporter', agent: 'reporter', description: 'Write the report.', expectedOutput: 'report complete', context: ['gatekeeper'] },
    ],
  });

  return { app, crew, agentIds, tools: tools as Record<string, unknown> };
}

export async function runShiftDurably(
  stages: ShiftStages,
  options: { storePath: string; shiftId: string; model?: string; provider?: unknown },
): Promise<{ workerId: string; dispatched: number; results?: unknown }> {
  // Omega durability records the shift run; the per-issue ledger remains the source of truth.
  const previousOmegaHome = process.env.OMEGA_HOME;
  const previousOmegaStoreKey = process.env.OMEGA_STORE_KEY;
  const omegaHome = `${options.storePath}.omega-home`;
  mkdirSync(omegaHome, { recursive: true });
  process.env.OMEGA_HOME = omegaHome;
  process.env.OMEGA_STORE_KEY = previousOmegaStoreKey ?? 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
  try {
    const { app } = createProofwatchCrew(stages, options);
    const controller = new DurableRunController({ runtime: app.runtime, store: new FileDurableRunStore(options.storePath) });
    await controller.submit(app.getAgent('scout') as never, { input: `Run shift ${options.shiftId}.` } as never, { metadata: { shiftId: options.shiftId } });
    return await new DurableRunWorker({ controller, recoverStaleAfterMs: 60000, maxRuns: 1 }).run();
  } finally {
    if (previousOmegaHome === undefined) delete process.env.OMEGA_HOME; else process.env.OMEGA_HOME = previousOmegaHome;
    if (previousOmegaStoreKey === undefined) delete process.env.OMEGA_STORE_KEY; else process.env.OMEGA_STORE_KEY = previousOmegaStoreKey;
  }
}
