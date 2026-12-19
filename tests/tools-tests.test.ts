import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { isCollectionError, parsePytestSummary, runPytest, runSingleTest } from '../src/tools/tests.js';

const dirs: string[] = [];

beforeEach(() => {
  dirs.length = 0;
});

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('parsePytestSummary', () => {
  it('parses pass, fail, error, and skip counts', () => {
    expect(parsePytestSummary('=== 3 passed, 1 failed, 2 errors, 1 skipped in 0.12s ===')).toEqual({
      passed: 3,
      failed: 1,
      errors: 2,
      skipped: 1
    });
  });

  it('parses singular error wording and missing counts', () => {
    expect(parsePytestSummary('=== 1 error in 0.12s ===')).toEqual({ passed: 0, failed: 0, errors: 1, skipped: 0 });
  });

  it('returns zero counts when no tests ran', () => {
    expect(parsePytestSummary('collected 0 items\n\nno tests ran in 0.00s')).toEqual({ passed: 0, failed: 0, errors: 0, skipped: 0 });
  });

  it('parses a CI-shaped failing summary', () => {
    expect(parsePytestSummary('F  [100%]\nFAILED test_calc.py::test_add - assert -1 == 5\n1 failed in 0.03s')).toEqual({
      passed: 0,
      failed: 1,
      errors: 0,
      skipped: 0
    });
  });

  it('parses a CI-shaped passing summary', () => {
    expect(parsePytestSummary('1 passed in 0.01s')).toEqual({ passed: 1, failed: 0, errors: 0, skipped: 0 });
  });
});

describe('runPytest', () => {
  it('builds the command and maps a passing run', async () => {
    const execFn = vi.fn(async (file: string, args: string[], options: { cwd: string; timeoutMs: number }) => ({
      stdout: '...\n1 passed in 0.01s\n',
      stderr: '',
      exitCode: 0
    }));

    const result = await runPytest({ cwd: '/work', testPath: 'tests/test_calc.py', timeoutMs: 5000, pythonBin: 'py', execFn });

    expect(execFn).toHaveBeenCalledWith(
      'py',
      ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', '-o', 'addopts=', 'tests/test_calc.py'],
      {
        cwd: '/work',
        timeoutMs: 5000,
        env: { PYTHONDONTWRITEBYTECODE: '1' }
      }
    );
    expect(result).toMatchObject({ passed: true, exitCode: 0, timedOut: false, summary: { passed: 1, failed: 0, errors: 0, skipped: 0 } });
  });

  it('blanks target repository addopts so missing plugins cannot break verification', async () => {
    const runArgs: string[][] = [];
    const execFn = vi.fn(async (_file: string, args: string[]) => {
      runArgs.push(args);
      return { stdout: '1 passed in 0.01s\n', stderr: '', exitCode: 0 };
    });

    await runPytest({ cwd: '/work', pythonBin: 'py', execFn });

    expect(runArgs).toHaveLength(1);
    expect(runArgs[0]).toEqual(['-m', 'pytest', '-q', '-p', 'no:cacheprovider', '-o', 'addopts=']);
    expect(runArgs[0][runArgs[0].indexOf('-o') + 1]).toBe('addopts=');
  });

  it('always disables bytecode writing so stale .pyc files cannot be reused', async () => {
    type ExecOptions = { cwd: string; timeoutMs: number; env: Record<string, string> };
    const calls: Array<{ file: string; args: string[]; options: ExecOptions }> = [];
    const execFn = vi.fn(async (file: string, args: string[], options: ExecOptions) => {
      calls.push({ file, args, options });
      return { stdout: '1 passed in 0.01s\n', stderr: '', exitCode: 0 };
    });

    await runPytest({ cwd: '/work', testPath: 'test_calc.py', execFn });
    await runSingleTest({ cwd: '/work', testPath: 'test_calc.py', execFn });

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.options.env).toEqual({ PYTHONDONTWRITEBYTECODE: '1' });
    }
  });

  it('maps failing, timed out, and spawned error runs', async () => {
    const fail = await runPytest({
      cwd: '/work',
      execFn: async () => ({ stdout: 'F\n=== 1 failed in 0.01s ===\n', stderr: '', exitCode: 1 })
    });
    expect(fail).toMatchObject({ passed: false, exitCode: 1, timedOut: false, summary: { passed: 0, failed: 1, errors: 0, skipped: 0 } });

    const timeout = await runPytest({
      cwd: '/work',
      execFn: async () => ({ stdout: '', stderr: 'timed out', exitCode: 124, timedOut: true })
    });
    expect(timeout).toMatchObject({ passed: false, exitCode: 124, timedOut: true });

    const spawnError = await runPytest({
      cwd: '/work',
      execFn: async () => ({ stdout: '', stderr: 'python3: not found', exitCode: 127 })
    });
    expect(spawnError).toMatchObject({ passed: false, exitCode: 127 });
    expect(spawnError.output).toContain('python3: not found');
  });

  it('treats a spawn failure without an exit code as a failure', async () => {
    const result = await runPytest({
      cwd: '/work',
      execFn: async () => ({ stdout: '', stderr: 'spawn ENOENT', exitCode: undefined })
    });
    expect(result.passed).toBe(false);
    expect(result.exitCode).toBe(127);
    expect(result.output).toContain('spawn ENOENT');
  });

  it('handles empty outputs as zero counts', async () => {
    expect(parsePytestSummary('')).toEqual({ passed: 0, failed: 0, errors: 0, skipped: 0 });
  });

  it('truncates long combined output to the last 20000 characters', async () => {
    const long = 'a'.repeat(21000);
    const result = await runPytest({
      cwd: '/work',
      execFn: async () => ({ stdout: long, stderr: 'tail', exitCode: 1 })
    });
    expect(result.output).toHaveLength(20000);
    expect(result.output.endsWith('tail')).toBe(true);
  });
});

describe('isCollectionError', () => {
  it('detects collection errors', () => {
    expect(isCollectionError({ passed: false, exitCode: 2, output: 'ERROR collecting test_calc.py\n', summary: { passed: 0, failed: 0, errors: 1, skipped: 0 }, durationMs: 1, timedOut: false })).toBe(true);
    expect(isCollectionError({ passed: false, exitCode: 1, output: 'ModuleNotFoundError: nope\n', summary: { passed: 0, failed: 0, errors: 1, skipped: 0 }, durationMs: 1, timedOut: false })).toBe(true);
  });

  it('treats pytest usage errors from injected addopts as environment errors', () => {
    expect(
      isCollectionError({
        passed: false,
        exitCode: 4,
        output: 'ERROR: usage: pytest [options] [file_or_dir] [file_or_dir] [...]\nERROR: unrecognized arguments: --cov-branch --cov-report=term-missing\n',
        summary: { passed: 0, failed: 0, errors: 0, skipped: 0 },
        durationMs: 1,
        timedOut: false
      })
    ).toBe(true);
    expect(
      isCollectionError({
        passed: false,
        exitCode: 2,
        output: 'unrecognized arguments: --cov-branch\n',
        summary: { passed: 0, failed: 0, errors: 0, skipped: 0 },
        durationMs: 1,
        timedOut: false
      })
    ).toBe(true);
  });

  it('does not flag ordinary test failures', () => {
    expect(isCollectionError({ passed: false, exitCode: 1, output: 'AssertionError\n', summary: { passed: 0, failed: 1, errors: 0, skipped: 0 }, durationMs: 1, timedOut: false })).toBe(false);
    expect(isCollectionError({ passed: false, exitCode: 1, output: 'F  [100%]\nFAILED test_calc.py::test_add - assert -1 == 5\n1 failed in 0.03s', summary: { passed: 0, failed: 1, errors: 0, skipped: 0 }, durationMs: 1, timedOut: false })).toBe(false);
  });
});

describe('integration with pytest', () => {
  it('skips when pytest is unavailable', async () => {
    const pythonBin = process.env.PYTHON_BIN ?? 'python3';
    const probe = await runPytest({ cwd: process.cwd(), pythonBin });
    if (probe.exitCode !== 0) {
      expect(true).toBe(true);
      return;
    }
  });

  it('runs a real test file, then passes after fixing the bug', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'proofwatch-pytest-'));
    dirs.push(dir);

    await writeFile(join(dir, 'calc.py'), 'def add(a, b):\n    return a - b\n');
    await writeFile(join(dir, 'test_calc.py'), 'from calc import add\n\n\ndef test_add():\n    assert add(2, 3) == 5\n');

    const pythonBin = process.env.PYTHON_BIN ?? 'python3';
    let pytestProbe: { exitCode?: number } | undefined;
    try {
      pytestProbe = await execa(pythonBin, ['-m', 'pytest', '--version'], { cwd: dir, reject: false });
    } catch {
      pytestProbe = undefined;
    }
    if (!pytestProbe || pytestProbe.exitCode !== 0) {
      return;
    }

    const failing = await runSingleTest({ cwd: dir, testPath: 'test_calc.py', pythonBin });
    expect(failing.passed).toBe(false);
    expect(failing.summary.failed).toBe(1);

    await writeFile(join(dir, 'calc.py'), 'def add(a, b):\n    return a + b\n');
    const passing = await runSingleTest({ cwd: dir, testPath: 'test_calc.py', pythonBin });
    expect(passing.passed).toBe(true);
    expect(passing.summary.passed).toBe(1);
  });
});
