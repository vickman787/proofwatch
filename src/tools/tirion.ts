import { execa } from 'execa';
import { existsSync as defaultExistsSync } from 'node:fs';
import { homedir as defaultHomedir } from 'node:os';
import { delimiter, join } from 'node:path';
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

export const TIRION_ERROR_EXCERPT_LIMIT = 500;

/** Dollar prices per million tokens, used only when the session itself carries no price. */
export const DEFAULT_TIRION_INPUT_USD_PER_MTOK = 0.3;
export const DEFAULT_TIRION_OUTPUT_USD_PER_MTOK = 1.2;

/** Provider profiles that route through FortyTwo, whose result-json leaves the session unpriced. */
const TOKEN_PRICED_PROFILES = new Set(['', 'fortytwo', 'openai-compatible', 'openai_compatible']);

/** Whether this provider profile has no session price and must be priced from its usage tokens. */
export function pricesTirionByTokens(providerProfile?: string): boolean {
  return TOKEN_PRICED_PROFILES.has(providerProfile?.trim().toLowerCase() ?? '');
}

function usdPerMtok(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * Prices an unpriced FortyTwo session from its token usage. Prices come from
 * PROOFWATCH_TIRION_INPUT_USD_PER_MTOK / PROOFWATCH_TIRION_OUTPUT_USD_PER_MTOK, so a rehearsal
 * shows a real spend instead of $0 and the shift's spend cap can actually trip.
 */
export function estimateTirionCostUsd(
  inputTokens: number,
  outputTokens: number,
  env: NodeJS.ProcessEnv = process.env,
  providerProfile?: string
): number {
  if (!pricesTirionByTokens(providerProfile)) return 0;
  if (inputTokens <= 0 && outputTokens <= 0) return 0;
  const inputPrice = usdPerMtok(env, 'PROOFWATCH_TIRION_INPUT_USD_PER_MTOK', DEFAULT_TIRION_INPUT_USD_PER_MTOK);
  const outputPrice = usdPerMtok(env, 'PROOFWATCH_TIRION_OUTPUT_USD_PER_MTOK', DEFAULT_TIRION_OUTPUT_USD_PER_MTOK);
  const usd = (inputTokens / 1_000_000) * inputPrice + (outputTokens / 1_000_000) * outputPrice;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

const BEARER_TOKEN_PATTERN = /Bearer\s+\S+/gi;
const API_KEY_PATTERN = /(sk-|github_pat_|ghp_)[A-Za-z0-9_-]+/g;

/** Strips credential-shaped strings from tirion failure output before it reaches the ledger. */
export function redactTirionSecrets(text: string): string {
  return text.replace(BEARER_TOKEN_PATTERN, 'Bearer [redacted]').replace(API_KEY_PATTERN, '[redacted]');
}

function tirionErrorExcerpt(stderr: string, stdout: string): string {
  const source = stderr.trim().length > 0 ? stderr : stdout;
  return redactTirionSecrets(source).trim().slice(0, TIRION_ERROR_EXCERPT_LIMIT);
}

function buildTirionFailure(summary: string, exitCode: number, stderr: string, stdout: string): string {
  const excerpt = tirionErrorExcerpt(stderr, stdout);
  return excerpt ? `${summary} (exit ${exitCode}): ${excerpt}` : `${summary} (exit ${exitCode})`;
}

export interface ParseTirionOptions {
  /** Environment the token prices are read from; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** The provider profile the call ran on; a FortyTwo profile is priced from its tokens. */
  providerProfile?: string;
}

export function parseTirionResult(stdout: string, exitCode: number, stderr = '', options: ParseTirionOptions = {}): TirionRunResult {
  const json = parseJsonFromStdout(stdout);
  if (!json) {
    return {
      ok: false,
      status: exitCode === 124 ? 'timeout' : 'unparseable',
      finalText: '',
      error: buildTirionFailure('unparseable tirion output', exitCode, stderr, stdout),
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      toolCalls: 0,
      exitCode
    };
  }

  const status = asString(json.outcome?.status) ?? 'unknown';
  const reportedMicros = readUsageNumber(json, 'estimated_usd_micros');
  const inputTokens = readUsageNumber(json, 'input_tokens');
  const outputTokens = readUsageNumber(json, 'output_tokens');
  const costUsd = reportedMicros > 0
    ? reportedMicros / 1_000_000
    : estimateTirionCostUsd(inputTokens, outputTokens, options.env ?? process.env, options.providerProfile);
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

export interface TirionSettingsOptions {
  /** Injectable filesystem probe, used for the PATH scan and the home fallback. */
  existsSync?: (path: string) => boolean;
  /** Injectable home directory lookup. */
  homedir?: () => string;
  /** Explicit PATH value to scan instead of `env.PATH`. */
  pathEnv?: string;
  /** Full override for the PATH lookup. */
  isOnPath?: (name: string) => boolean;
}

const TIRION_BINARY_NAME = 'tirion';

function isTirionOnPath(env: NodeJS.ProcessEnv, options: TirionSettingsOptions): boolean {
  if (options.isOnPath) return options.isOnPath(TIRION_BINARY_NAME);
  const exists = options.existsSync ?? defaultExistsSync;
  const pathEnv = options.pathEnv ?? env.PATH ?? process.env.PATH ?? '';
  return pathEnv
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .some((entry) => exists(join(entry, TIRION_BINARY_NAME)));
}

/**
 * Resolves the tirion executable: the env override wins, then a tirion already on
 * PATH, then the user-local install at `~/.local/bin/tirion`, then bare `tirion`.
 */
export function resolveTirionBinaryPath(env: NodeJS.ProcessEnv, options: TirionSettingsOptions = {}): string {
  const override = env.PROOFWATCH_TIRION_BINARY?.trim();
  if (override) return override;
  if (isTirionOnPath(env, options)) return TIRION_BINARY_NAME;
  const exists = options.existsSync ?? defaultExistsSync;
  const homedir = options.homedir ?? defaultHomedir;
  const homeBinary = join(homedir(), '.local', 'bin', TIRION_BINARY_NAME);
  return exists(homeBinary) ? homeBinary : TIRION_BINARY_NAME;
}

export function resolveTirionSettings(
  config: ProofwatchConfig,
  env: NodeJS.ProcessEnv,
  options: TirionSettingsOptions = {}
): { binaryPath: string; providerProfile?: string; model: string } {
  const binaryPath = resolveTirionBinaryPath(env, options);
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
    const parsed = parseTirionResult(result.stdout, result.exitCode, result.stderr, {
      env: { ...process.env, ...options.env },
      providerProfile: options.providerProfile
    });
    if (parsed.status === 'unparseable' && result.exitCode === timedOutExitCode) {
      parsed.status = 'timeout';
    }
    return parsed;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'tirion spawn error';
    return {
      ok: false,
      status: 'spawn_error',
      finalText: '',
      error: buildTirionFailure('tirion spawn failed', 1, message, ''),
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      toolCalls: 0,
      exitCode: 1
    };
  }
}
