import { mkdirSync } from 'node:fs';

import {
  agent,
  ChatCompletionsCompatibleProvider,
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

/**
 * The stages one shift must run. The crew's five tasks map onto them: the reproducer and the
 * fixer both drive `processQueue`, so it is one stage that must run exactly once.
 */
export const OMEGA_CREW_STAGES = ['scout', 'processQueue', 'gateSummary', 'report'] as const;

export type OmegaCrewStage = (typeof OMEGA_CREW_STAGES)[number];

/**
 * The FortyTwo route the Omega crew runs on unless the environment names another one. Every stage
 * spends the user's FortyTwo credit; OpenAI is reachable only when a vendor-prefixed model (such as
 * `openai:gpt-6-luna`) is configured explicitly.
 */
export const DEFAULT_OMEGA_FORTYTWO_MODEL = 'deepseek/deepseek-v4.1-flash-1017';
export const DEFAULT_OMEGA_FORTYTWO_BASE_URL = 'https://api.fortytwo.network/v1';
export const DEFAULT_OMEGA_FORTYTWO_KEY_ENV = 'FORTYTWO_API_KEY';

/** An OpenAI-compatible provider: a base URL, a wire model, and a key read from `keyEnv`. */
export interface OmegaChatCompletionsProviderConfig {
  kind: 'chat-completions';
  /** The provider id agents name in `model`, such as `fortytwo:deepseek/deepseek-v4.1-flash-1017`. */
  id: string;
  /** The model sent on the wire. */
  model: string;
  baseUrl: string;
  apiKey: string;
  /** The environment variable the key came from; never the key itself. */
  keyEnv: string;
}

/** An explicitly vendor-prefixed model, built by the SDK's own `createProviderFromModel`. */
export interface OmegaModelSpecProviderConfig {
  kind: 'model-spec';
  spec: string;
}

export type OmegaProviderConfig = OmegaChatCompletionsProviderConfig | OmegaModelSpecProviderConfig;

export type OmegaEnv = Readonly<Record<string, string | undefined>>;

/** The model named in `PROOFWATCH_OMEGA_MODEL`, else the FortyTwo DeepSeek default. */
export function resolveOmegaModel(env: { PROOFWATCH_OMEGA_MODEL?: string | undefined }): string {
  const value = env.PROOFWATCH_OMEGA_MODEL?.trim();
  return value ? value : DEFAULT_OMEGA_FORTYTWO_MODEL;
}

/** The provider id agents name for a bare wire model: FortyTwo unless the model already carries a vendor. */
export function omegaModelSpec(model: string): string {
  return model.includes(':') ? model : `fortytwo:${model}`;
}

function stripVendorPrefix(model: string): string {
  const match = /^[A-Za-z0-9_-]+:(.+)$/.exec(model);
  return match?.[1]?.trim() || model;
}

function trimBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

/**
 * Which provider the Omega crew builds when no provider is injected.
 *
 * 1. `PROOFWATCH_OMEGA_MODEL` with a vendor prefix and no base URL override ->
 *    `createProviderFromModel(spec)`, so `openai:gpt-6-luna` stays the explicit OpenAI route.
 * 2. `PROOFWATCH_OMEGA_BASE_URL` -> an OpenAI-compatible provider at that base URL, with the
 *    optional `PROOFWATCH_OMEGA_MODEL` as its bare wire model.
 * 3. Neither -> FortyTwo DeepSeek at `DEFAULT_OMEGA_FORTYTWO_BASE_URL`.
 *
 * The key comes from the variable named by `PROOFWATCH_OMEGA_API_KEY_ENV` (`FORTYTWO_API_KEY` by
 * default). A missing key throws naming that variable; a key value is never printed or embedded in
 * the error.
 */
export function resolveOmegaProviderConfig(env: OmegaEnv): OmegaProviderConfig {
  const configuredModel = env.PROOFWATCH_OMEGA_MODEL?.trim() ?? '';
  const configuredBaseUrl = trimBaseUrl(env.PROOFWATCH_OMEGA_BASE_URL?.trim() ?? '');
  const keyEnv = env.PROOFWATCH_OMEGA_API_KEY_ENV?.trim() || DEFAULT_OMEGA_FORTYTWO_KEY_ENV;

  if (!configuredBaseUrl && configuredModel.includes(':')) {
    return { kind: 'model-spec', spec: configuredModel };
  }

  const model = stripVendorPrefix(configuredModel) || DEFAULT_OMEGA_FORTYTWO_MODEL;
  const baseUrl = configuredBaseUrl || DEFAULT_OMEGA_FORTYTWO_BASE_URL;
  const apiKey = env[keyEnv]?.trim();
  if (!apiKey) {
    throw new Error(
      `Omega provider has no API key: set ${keyEnv} in the environment (PROOFWATCH_OMEGA_API_KEY_ENV names the variable to read; it defaults to ${DEFAULT_OMEGA_FORTYTWO_KEY_ENV}).`,
    );
  }

  return {
    kind: 'chat-completions',
    id: baseUrl === DEFAULT_OMEGA_FORTYTWO_BASE_URL ? omegaModelSpec(model) : `openai-compatible:${model}`,
    model,
    baseUrl,
    apiKey,
    keyEnv,
  };
}

/**
 * The provider the crew runs on. An injected provider (tests, embeddings) is used verbatim and the
 * agent model is the injected model string; otherwise the environment decides, with `options.model`
 * overriding `PROOFWATCH_OMEGA_MODEL`.
 */
function resolveCrewProvider(options?: { model?: string; provider?: unknown }): { provider: unknown; agentModel: string } {
  if (options?.provider !== undefined) {
    return { provider: options.provider, agentModel: options.model ?? resolveOmegaModel(process.env) };
  }

  const env: OmegaEnv =
    options?.model === undefined ? process.env : { ...process.env, PROOFWATCH_OMEGA_MODEL: options.model };
  const config = resolveOmegaProviderConfig(env);
  if (config.kind === 'model-spec') {
    return { provider: createProviderFromModel(config.spec), agentModel: config.spec };
  }

  return {
    provider: new ChatCompletionsCompatibleProvider({
      id: config.id,
      model: config.model,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
    }),
    agentModel: config.id,
  };
}

/**
 * Says, in the agent's own tool name, that the stage runs only when the model calls the tool: a
 * model that answers without calling it leaves the shift a no-op.
 */
export function stageToolDirective(toolName: string): string {
  return `You MUST call your ${toolName} tool exactly once now, then reply with a one-line summary of its result. Do not answer without calling the tool.`;
}

export interface ProofwatchCrew {
  app: ReturnType<typeof createOmega>;
  crew: ReturnType<typeof defineCrew>;
  agentIds: readonly string[];
  tools: Record<string, unknown>;
  /** Which stages actually started, in the order they started. */
  executedStages(): OmegaCrewStage[];
  /**
   * The once-guarded report stage. A shift that aborted before the reporter ran still gets its
   * report attempt, because the report is the only place a failure becomes visible.
   */
  runReportStage(): Promise<unknown>;
  /**
   * Stage errors captured by the crew instead of being lost inside an agent tool result, in stage
   * order. A shift that has any of these must not return as a clean success.
   */
  stageErrors(): { stage: OmegaCrewStage; error: unknown }[];
}

/** The end of an error's message, which is where a failing command states its cause. */
export function errorTail(error: unknown, limit = 500): string {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const text = message.trim();
  const tail = text.length > limit ? text.slice(-limit) : text;
  return tail || 'unknown error';
}

export function createProofwatchCrew(
  stages: ShiftStages,
  options?: { model?: string; provider?: unknown },
): ProofwatchCrew {
  const { provider, agentModel } = resolveCrewProvider(options);
  const agentIds = ['scout', 'reproducer', 'fixer', 'gatekeeper', 'reporter'] as const;

  // Stage tracking lives here, not in the caller: the durable scout submission and the crew's scout
  // task can both reach the scout tool, and only the first call per stage may run work. A rejected
  // stage is recorded here as well as returned, so the shift can never mistake it for a clean run.
  const executed: OmegaCrewStage[] = [];
  const captured = new Map<OmegaCrewStage, unknown>();
  const runOnce = (stage: OmegaCrewStage, run: () => Promise<unknown>): (() => Promise<unknown>) => {
    let started: Promise<unknown> | null = null;
    return (): Promise<unknown> => {
      if (!started) {
        executed.push(stage);
        started = run().catch((error: unknown) => {
          captured.set(stage, error);
          throw error;
        });
      }
      return started;
    };
  };

  const runScoutOnce = runOnce('scout', () => stages.scout());
  const runQueuedOnce = runOnce('processQueue', () => stages.processQueue());
  const runGateOnce = runOnce('gateSummary', () => stages.gateSummary());
  const runReportOnce = runOnce('report', () => stages.report());

  const tools = {
    scout: tool({ name: 'scout', description: 'Run the scouting stage.', inputSchema: {}, execute: async () => runScoutOnce() as never }),
    reproduce: tool({ name: 'reproduce', description: 'Run the reproduction and fix queue stage once.', inputSchema: {}, execute: async () => runQueuedOnce() as never }),
    fix: tool({ name: 'fix', description: 'Run the reproduction and fix queue stage once.', inputSchema: {}, execute: async () => runQueuedOnce() as never }),
    gate: tool({ name: 'gate', description: 'Summarize the gate decision.', inputSchema: {}, execute: async () => runGateOnce() as never }),
    report: tool({ name: 'report', description: 'Draft the report.', inputSchema: {}, execute: async () => runReportOnce() as never }),
  } as const;

  const app = createOmega({
    providers: [provider as never],
    agents: [
      agent({ id: 'scout', name: 'scout', instructions: `Scout first. Never fix without a failing test. Fork only. Draft PRs only. ${stageToolDirective('scout')}`, model: agentModel, tools: [tools.scout] }),
      agent({ id: 'reproducer', name: 'reproducer', instructions: `Reproduce the bug with a failing test before any fix. Fork only. Draft PRs only. ${stageToolDirective('reproduce')}`, model: agentModel, tools: [tools.reproduce] }),
      agent({ id: 'fixer', name: 'fixer', instructions: `Fix only after a failing test exists. Fork only. Draft PRs only. ${stageToolDirective('fix')}`, model: agentModel, tools: [tools.fix] }),
      agent({ id: 'gatekeeper', name: 'gatekeeper', instructions: `Sonar gate decides. Do not override the gate. ${stageToolDirective('gate')}`, model: agentModel, tools: [tools.gate] }),
      agent({ id: 'reporter', name: 'reporter', instructions: `Report the ledger truthfully. Draft PRs only. ${stageToolDirective('report')}`, model: agentModel, tools: [tools.report] }),
    ],
  });

  const crew = defineCrew({
    app,
    tasks: [
      { id: 'scout', agent: 'scout', description: `Scout the issue. ${stageToolDirective('scout')}`, expectedOutput: 'scout complete' },
      { id: 'reproducer', agent: 'reproducer', description: `Reproduce the bug. ${stageToolDirective('reproduce')}`, expectedOutput: 'reproduction complete', context: ['scout'] },
      { id: 'fixer', agent: 'fixer', description: `Fix the bug. ${stageToolDirective('fix')}`, expectedOutput: 'fix complete', context: ['reproducer'] },
      { id: 'gatekeeper', agent: 'gatekeeper', description: `Check the gate. ${stageToolDirective('gate')}`, expectedOutput: 'gate complete', context: ['fixer'] },
      { id: 'reporter', agent: 'reporter', description: `Write the report. ${stageToolDirective('report')}`, expectedOutput: 'report complete', context: ['gatekeeper'] },
    ],
  });

  return {
    app,
    crew,
    agentIds,
    tools: tools as Record<string, unknown>,
    executedStages: () => [...executed],
    runReportStage: runReportOnce,
    stageErrors: () => OMEGA_CREW_STAGES.filter((stage) => captured.has(stage)).map((stage) => ({ stage, error: captured.get(stage) })),
  };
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
    const { app, crew, executedStages, runReportStage, stageErrors } = createProofwatchCrew(stages, options);
    const controller = new DurableRunController({ runtime: app.runtime, store: new FileDurableRunStore(options.storePath) });
    await controller.submit(app.getAgent('scout') as never, { input: `Run shift ${options.shiftId}.` } as never, { metadata: { shiftId: options.shiftId } });
    const worker = await new DurableRunWorker({ controller, recoverStaleAfterMs: 60000, maxRuns: 1 }).run();
    // The durable record above only tracks the shift: the crew is what actually runs the stages,
    // sequentially, scout -> reproducer -> fixer -> gatekeeper -> reporter.
    let kickoff: unknown;
    let kickoffError: unknown;
    try {
      kickoff = await crew.kickoff({ shiftId: options.shiftId });
    } catch (error) {
      // An aborted kickoff still has to end in a report and in an error, not in a clean success.
      kickoffError = error;
    }
    if (stageErrors().length > 0 || kickoffError !== undefined) {
      // The report is the shift's only record of a failure, so it is attempted even here.
      try {
        await runReportStage();
      } catch {
        // Already captured as a stage error, and the failure thrown below names it.
      }
      const details = stageErrors().map(({ stage, error }) => `${stage} failed: ${errorTail(error)}`);
      if (kickoffError !== undefined) details.push(`omega kickoff failed: ${errorTail(kickoffError)}`);
      throw new Error(`Omega crew stage(s) failed: ${details.join('; ')}`);
    }
    const ran = new Set<OmegaCrewStage>(executedStages());
    const missing = OMEGA_CREW_STAGES.filter((stage) => !ran.has(stage));
    if (missing.length > 0) throw new Error(`Omega crew finished without running stage(s): ${missing.join(', ')}`);
    return { workerId: worker.workerId, dispatched: worker.dispatched, results: kickoff };
  } finally {
    if (previousOmegaHome === undefined) delete process.env.OMEGA_HOME; else process.env.OMEGA_HOME = previousOmegaHome;
    if (previousOmegaStoreKey === undefined) delete process.env.OMEGA_STORE_KEY; else process.env.OMEGA_STORE_KEY = previousOmegaStoreKey;
  }
}
