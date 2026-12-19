import { execa } from 'execa';

export interface PytestSummary {
  passed: number;
  failed: number;
  errors: number;
  skipped: number;
}

export interface PytestRunResult {
  passed: boolean;
  exitCode: number;
  output: string;
  summary: PytestSummary;
  durationMs: number;
  timedOut: boolean;
}

export interface PytestExecOptions {
  cwd: string;
  timeoutMs: number;
  env: Record<string, string>;
}

export type PytestExecFn = (
  file: string,
  args: string[],
  options: PytestExecOptions
) => Promise<{ stdout: string; stderr: string; exitCode?: number; timedOut?: boolean }>;

const DEFAULT_TIMEOUT_MS = 120000;
const OUTPUT_LIMIT = 20000;

function truncateOutput(output: string): string {
  if (output.length <= OUTPUT_LIMIT) return output;
  return output.slice(-OUTPUT_LIMIT);
}

function joinOutput(stdout: string, stderr: string): string {
  const combined = `${stdout}${stdout && stderr ? '\n' : ''}${stderr}`;
  return truncateOutput(combined);
}

function normalizeCount(value: string | undefined): number {
  if (!value) return 0;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parsePytestSummary(output: string): PytestSummary {
  if (/no tests ran/i.test(output)) {
    return { passed: 0, failed: 0, errors: 0, skipped: 0 };
  }

  const counts: PytestSummary = { passed: 0, failed: 0, errors: 0, skipped: 0 };
  const lines = output.split(/\r?\n/);
  for (const line of lines) {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    for (let index = 0; index + 1 < tokens.length; index += 1) {
      const number = Number.parseInt(tokens[index], 10);
      if (!Number.isFinite(number)) continue;
      let word = tokens[index + 1].toLowerCase();
      while (word.length > 0 && '.,;:!?'.includes(word[word.length - 1])) {
        word = word.slice(0, -1);
      }
      if (word === 'passed') counts.passed = number;
      else if (word === 'failed') counts.failed = number;
      else if (word === 'error' || word === 'errors') counts.errors = number;
      else if (word === 'skipped') counts.skipped = number;
    }
  }
  return counts;
}

async function defaultExecFn(
  file: string,
  args: string[],
  options: PytestExecOptions
): Promise<{ stdout: string; stderr: string; exitCode: number; timedOut?: boolean }> {
  try {
    const result = await execa(file, args, { cwd: options.cwd, env: options.env, reject: false, timeout: options.timeoutMs });
    return {
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      exitCode: result.exitCode ?? 127,
      timedOut: result.timedOut || undefined
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { stdout: '', stderr: message, exitCode: 127 };
  }
}

export async function runPytest(options: { cwd: string; testPath?: string; timeoutMs?: number; pythonBin?: string; execFn?: PytestExecFn }): Promise<PytestRunResult> {
  const pythonBin = options.pythonBin ?? 'python3';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // `-o addopts=` blanks target-repo addopts (for example --cov* flags from tox.ini) so
  // verification runs cannot fail on plugins the Proofwatch interpreter does not have.
  const args = ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', '-o', 'addopts='];
  if (options.testPath) args.push(options.testPath);

  const startedAt = Date.now();
  const execFn = options.execFn ?? defaultExecFn;
  const result = await execFn(pythonBin, args, { cwd: options.cwd, timeoutMs, env: { PYTHONDONTWRITEBYTECODE: '1' } });
  const durationMs = Date.now() - startedAt;
  const output = joinOutput(result.stdout, result.stderr);
  const summary = parsePytestSummary(output);
  const timedOut = Boolean(result.timedOut);
  const exitCode = typeof result.exitCode === 'number' ? result.exitCode : 127;
  return {
    passed: exitCode === 0 && !timedOut,
    exitCode,
    output,
    summary,
    durationMs,
    timedOut
  };
}

export async function runSingleTest(options: { cwd: string; testPath: string; timeoutMs?: number; pythonBin?: string; execFn?: PytestExecFn }): Promise<PytestRunResult> {
  return runPytest(options);
}

export function isCollectionError(result: PytestRunResult): boolean {
  // pytest usage errors (exit 4) and rejected arguments are environment problems, not
  // failing tests: retrying the fix cannot help, so treat them like collection errors.
  if (result.exitCode === 4) return true;
  if (/unrecognized arguments/i.test(result.output)) return true;
  return (result.exitCode === 2 || result.summary.errors > 0) && /ERROR collecting|ModuleNotFoundError|ImportError|SyntaxError/i.test(result.output);
}
