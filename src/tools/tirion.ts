import { execa } from 'execa';
import type { ProofwatchConfig } from '../config.js';

export interface TirionSpawnResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type TirionSpawnFn = (
  file: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }
) => Promise<TirionSpawnResult>;

export interface TirionRunOptions {
  prompt: string;
  cwd: string;
  binaryPath?: string;
  providerProfile?: string;
  model?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  spawnFn?: TirionSpawnFn;
}

export interface TirionRunResult {
  ok: boolean;
  status: string;
  finalText: string;
  error?: string;
  sessionId?: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  toolCalls: number;
  exitCode: number;
}

type TirionResultJson = {
  outcome?: { status?: unknown };
  final_text?: unknown;
  error?: unknown;
  session_id?: unknown;
  usage?: {
    session?: { estimated_usd_micros?: unknown; input_tokens?: unknown; output_tokens?: unknown };
    turn?: { estimated_usd_micros?: unknown; input_tokens?: unknown; output_tokens?: unknown };
  };
  tools?: { calls?: unknown };
};

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function parseJsonFromStdout(stdout: string): TirionResultJson | undefined {
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  const candidates = [stdout.trim(), ...lines.slice().reverse()];
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as TirionResultJson;
    } catch {
      // keep scanning
    }
  }
  return undefined;
}

function readUsageNumber(json: TirionResultJson | undefined, field: 'estimated_usd_micros' | 'input_tokens' | 'output_tokens'): number {
  const session = json?.usage?.session;
  const turn = json?.usage?.turn;
  return asNumber(session?.[field]) ?? asNumber(turn?.[field]) ?? 0;
}

export function parseTirionResult(stdout: string, exitCode: number): TirionRunResult {
  const json = parseJsonFromStdout(stdout);
  if (!json) {
    return {
      ok: false,
      status: exitCode === 124 ? 'timeout' : 'unparseable',
      finalText: '',
      error: 'unparseable tirion output',
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      toolCalls: 0,
      exitCode
    };
  }

  const status = asString(json.outcome?.status) ?? 'unknown';
  const costUsd = readUsageNumber(json, 'estimated_usd_micros') / 1_000_000;
  const inputTokens = readUsageNumber(json, 'input_tokens');
  const outputTokens = readUsageNumber(json, 'output_tokens');
  const toolCalls = asNumber(json.tools?.calls) ?? 0;
  const finalText = asString(json.final_text) ?? '';
  const error = asString(json.error);
  const sessionId = asString(json.session_id);

  return {
    ok: exitCode === 0 && status === 'completed',
    status,
    finalText,
    error,
    sessionId,
    costUsd,
    inputTokens,
    outputTokens,
    toolCalls,
    exitCode
  };
}

export function resolveTirionSettings(config: ProofwatchConfig, env: NodeJS.ProcessEnv): { binaryPath: string; providerProfile?: string; model: string } {
  const binaryPath = env.PROOFWATCH_TIRION_BINARY?.trim() || 'tirion';
  const providerProfile = env.PROOFWATCH_TIRION_PROVIDER_PROFILE?.trim() || config.tirionProviderProfile;
  const model = env.PROOFWATCH_TIRION_MODEL?.trim() || config.tirionModel;
  return { binaryPath, providerProfile: providerProfile || undefined, model };
}

export async function runTirion(options: TirionRunOptions): Promise<TirionRunResult> {
  const timeoutMs = options.timeoutMs ?? 900_000;
  const timeoutSeconds = Math.ceil(timeoutMs / 1000);
  const timedOutExitCode = 124;
  const args = [
    '--prompt',
    options.prompt,
    '--prompt-permission-mode',
    'fail-on-ask',
    '--format',
    'result-json',
    '--timeout',
    String(timeoutSeconds)
  ];
  if (options.providerProfile) {
    args.push('--build-provider-profile', options.providerProfile);
  }
  if (options.model) {
    args.push('--build-base-model', options.model);
  }

  const spawnFn: TirionSpawnFn = options.spawnFn ?? (async (file, spawnArgs, spawnOptions) => {
    try {
      const result = await execa(file, spawnArgs, {
        cwd: spawnOptions.cwd,
        env: { ...process.env, ...options.env },
        reject: false,
        timeout: spawnOptions.timeoutMs,
        forceKillAfterTimeout: true
      });
      return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode ?? 0 };
    } catch (error: unknown) {
      if (typeof error === 'object' && error !== null && 'timedOut' in error && (error as { timedOut?: boolean }).timedOut) {
        return { stdout: '', stderr: '', exitCode: timedOutExitCode };
      }
      const message = error instanceof Error ? error.message : 'tirion spawn failed';
      return { stdout: '', stderr: message, exitCode: 1 };
    }
  });

  try {
    const result = await spawnFn(options.binaryPath ?? 'tirion', args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      timeoutMs
    });
    const parsed = parseTirionResult(result.stdout, result.exitCode);
    if (parsed.status === 'unparseable' && result.exitCode === timedOutExitCode) {
      parsed.status = 'timeout';
    }
    return parsed;
  } catch (error: unknown) {
    return {
      ok: false,
      status: 'spawn_error',
      finalText: '',
      error: error instanceof Error ? error.message : 'tirion spawn error',
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      toolCalls: 0,
      exitCode: 1
    };
  }
}
