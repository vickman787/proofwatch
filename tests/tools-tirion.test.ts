import { afterEach, describe, expect, it } from 'vitest';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { estimateTirionCostUsd, parseTirionResult, resolveTirionSettings, runTirion } from '../src/tools/tirion.js';
import type { ProofwatchConfig } from '../src/config.js';

const baseConfig: ProofwatchConfig = {
  forkRepo: 'owner/repo',
  issueLabel: 'bug',
  maxIssuesPerNight: 15,
  spendCapUsd: 20,
  reportBy: '06:00',
  sonarProjectKey: 'key',
  model: 'openai:gpt-5.4-mini',
  tirionModel: 'gpt-5.4-mini',
  tirionBinary: 'tirion',
  tirionProviderProfile: undefined,
  ledgerDir: '.proofwatch/ledger',
  logDir: 'logs'
};

const tmpDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempBinary(contents: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'proofwatch-tirion-'));
  tmpDirs.push(dir);
  const file = join(dir, 'tirion.js');
  await writeFile(file, contents);
  await chmod(file, 0o755);
  return file;
}

const noLocalTirion = { existsSync: () => false, homedir: () => '/home/tester', pathEnv: '/usr/bin:/bin' };

describe('resolveTirionSettings', () => {
  it('uses config defaults when env is empty', () => {
    expect(resolveTirionSettings(baseConfig, {}, noLocalTirion)).toEqual({ binaryPath: 'tirion', model: 'gpt-5.4-mini' });
  });

  it('applies env overrides and ignores empty strings', () => {
    expect(
      resolveTirionSettings(baseConfig, {
        PROOFWATCH_TIRION_BINARY: 'custom-tirion',
        PROOFWATCH_TIRION_PROVIDER_PROFILE: 'openai-compatible',
        PROOFWATCH_TIRION_MODEL: 'deepseek/deepseek-v4.1-flash-1017'
      })
    ).toEqual({
      binaryPath: 'custom-tirion',
      providerProfile: 'openai-compatible',
      model: 'deepseek/deepseek-v4.1-flash-1017'
    });

    expect(
      resolveTirionSettings({ ...baseConfig, tirionProviderProfile: 'config-profile', tirionModel: 'config-model' }, {
        PROOFWATCH_TIRION_BINARY: '   ',
        PROOFWATCH_TIRION_PROVIDER_PROFILE: '\t',
        PROOFWATCH_TIRION_MODEL: '\n'
      }, noLocalTirion)
    ).toEqual({ binaryPath: 'tirion', providerProfile: 'config-profile', model: 'config-model' });
  });

  it('uses the user-local binary when it exists and tirion is not on PATH', () => {
    const settings = resolveTirionSettings(baseConfig, {}, {
      existsSync: (path) => path === '/home/tester/.local/bin/tirion',
      homedir: () => '/home/tester',
      pathEnv: '/usr/local/bin:/usr/bin:/bin'
    });
    expect(settings).toEqual({ binaryPath: '/home/tester/.local/bin/tirion', model: 'gpt-5.4-mini' });
  });

  it('prefers tirion on PATH over the user-local binary', () => {
    const checked: string[] = [];
    const settings = resolveTirionSettings(baseConfig, { PATH: '/opt/bin:/home/tester/.local/bin' }, {
      existsSync: (path) => {
        checked.push(path);
        return true;
      },
      homedir: () => '/home/tester'
    });
    expect(settings.binaryPath).toBe('tirion');
    expect(checked).toEqual(['/opt/bin/tirion']);
    expect(resolveTirionSettings(baseConfig, {}, { isOnPath: (name) => name === 'tirion' }).binaryPath).toBe('tirion');
  });

  it('lets the env override win over the user-local binary', () => {
    const settings = resolveTirionSettings(baseConfig, { PROOFWATCH_TIRION_BINARY: '/opt/custom/tirion' }, {
      existsSync: () => true,
      homedir: () => '/home/tester',
      pathEnv: '/usr/bin'
    });
    expect(settings.binaryPath).toBe('/opt/custom/tirion');
  });

  it('falls back to tirion when neither PATH nor the user-local binary exists', () => {
    expect(resolveTirionSettings(baseConfig, {}, noLocalTirion).binaryPath).toBe('tirion');
    expect(
      resolveTirionSettings(baseConfig, { PATH: ':/usr/bin:' }, {
        existsSync: () => false,
        homedir: () => '/home/tester'
      }).binaryPath
    ).toBe('tirion');
  });
});

describe('parseTirionResult', () => {
  it('parses completed result-json', () => {
    const result = parseTirionResult(
      JSON.stringify({
        outcome: { status: 'completed' },
        final_text: 'done',
        session_id: 'sess-1',
        usage: { session: { estimated_usd_micros: 2500000, input_tokens: 12, output_tokens: 34 } },
        tools: { calls: 7 }
      }),
      0
    );

    expect(result).toMatchObject({
      ok: true,
      status: 'completed',
      finalText: 'done',
      sessionId: 'sess-1',
      costUsd: 2.5,
      inputTokens: 12,
      outputTokens: 34,
      toolCalls: 7,
      exitCode: 0
    });
  });

  it('falls back to turn usage and reports failed outcome', () => {
    const result = parseTirionResult(
      JSON.stringify({
        outcome: { status: 'failed' },
        error: 'bad prompt',
        usage: { turn: { estimated_usd_micros: 400000, input_tokens: 5, output_tokens: 6 } },
        tools: { calls: 2 }
      }),
      1
    );

    expect(result).toMatchObject({
      ok: false,
      status: 'failed',
      finalText: '',
      error: 'bad prompt',
      costUsd: 0.4,
      inputTokens: 5,
      outputTokens: 6,
      toolCalls: 2,
      exitCode: 1
    });
  });

  it('parses JSON on the last line after noise', () => {
    const result = parseTirionResult(`noise\nmore\n${JSON.stringify({ outcome: { status: 'completed' }, final_text: 'ok' })}`, 0);
    expect(result.ok).toBe(true);
    expect(result.finalText).toBe('ok');
  });

  it('returns unparseable with the exit code and a stdout excerpt when stdout has no JSON', () => {
    expect(parseTirionResult('hello world', 2)).toMatchObject({
      ok: false,
      status: 'unparseable',
      finalText: '',
      costUsd: 0,
      error: 'unparseable tirion output (exit 2): hello world',
      exitCode: 2
    });
  });

  it('prefers the stderr excerpt and redacts secrets in it', () => {
    const bearerToken = ['sk', 'live', 'abc123'].join('-');
    const githubPat = ['gith', 'ub_pat_', 'ABCdef456'].join('');
    const shortToken = ['gh', 'p_', 'zzz789'].join('');
    const stderr = `Authorization: Bearer ${bearerToken}\nleaked ${githubPat} and ${shortToken}\n`;
    const error = parseTirionResult('not json', 3, stderr).error ?? '';
    expect(error).toMatch(/^unparseable tirion output \(exit 3\): /);
    expect(error).toContain('Bearer [redacted]');
    expect(error).not.toContain(bearerToken);
    expect(error).not.toContain(githubPat);
    expect(error).not.toContain(shortToken);
    expect(error).not.toContain('not json');
  });

  it('caps the failure excerpt at 500 characters', () => {
    const error = parseTirionResult('', 5, 'e'.repeat(900)).error ?? '';
    const excerpt = error.slice('unparseable tirion output (exit 5): '.length);
    expect(excerpt).toHaveLength(500);
    expect(excerpt).toBe('e'.repeat(500));
  });

  it('marks timeouts when exit code is 124 and output is empty', () => {
    expect(parseTirionResult('', 124)).toMatchObject({ status: 'timeout', ok: false, exitCode: 124 });
  });

  it('falls back to unknown status and zero defaults for partial JSON', () => {
    expect(parseTirionResult(JSON.stringify({ final_text: 5, tools: { calls: 'x' } }), 0)).toMatchObject({
      ok: false,
      status: 'unknown',
      finalText: '',
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      toolCalls: 0
    });
  });

  it('parses a JSON object from the last non-empty line even when the whole stdout is invalid', () => {
    expect(parseTirionResult(`{"broken":\nnope\n${JSON.stringify({ outcome: { status: 'completed' }, final_text: 'tail' })}`, 0)).toMatchObject({
      ok: true,
      status: 'completed',
      finalText: 'tail'
    });
  });
});

describe('token-priced cost estimation', () => {
  const unpricedResult = (usage: Record<string, unknown>): string =>
    JSON.stringify({ outcome: { status: 'completed' }, final_text: 'done', usage: { session: usage } });

  it('prices an unpriced openai_compatible session at the default 0.30/1.20 per Mtok', () => {
    const result = parseTirionResult(
      unpricedResult({ estimated_usd_micros: null, input_tokens: 2_000_000, output_tokens: 1_000_000 }),
      0,
      '',
      { env: {}, providerProfile: 'openai_compatible' }
    );

    expect(result.costUsd).toBe(1.8);
    expect(estimateTirionCostUsd(2_000_000, 1_000_000, {}, 'openai_compatible')).toBe(1.8);
  });

  it('prices an absent session price from tokens too', () => {
    const result = parseTirionResult(unpricedResult({ input_tokens: 1_000_000, output_tokens: 1_000_000 }), 0, '', {
      env: {},
      providerProfile: 'openai_compatible'
    });

    expect(result.costUsd).toBe(1.5);
  });

  it('lets the env price overrides change the estimate', () => {
    const env = { PROOFWATCH_TIRION_INPUT_USD_PER_MTOK: '3', PROOFWATCH_TIRION_OUTPUT_USD_PER_MTOK: '15' };
    const result = parseTirionResult(
      unpricedResult({ input_tokens: 1_000_000, output_tokens: 1_000_000 }),
      0,
      '',
      { env, providerProfile: 'openai_compatible' }
    );

    expect(result.costUsd).toBe(18);
    expect(estimateTirionCostUsd(1_000_000, 1_000_000, env, 'openai_compatible')).toBe(18);
  });

  it('keeps a reported estimated_usd_micros over the estimate', () => {
    const result = parseTirionResult(
      unpricedResult({ estimated_usd_micros: 2_500_000, input_tokens: 1_000_000, output_tokens: 1_000_000 }),
      0,
      '',
      { env: { PROOFWATCH_TIRION_INPUT_USD_PER_MTOK: '300', PROOFWATCH_TIRION_OUTPUT_USD_PER_MTOK: '1500' }, providerProfile: 'openai_compatible' }
    );

    expect(result.costUsd).toBe(2.5);
  });

  it('yields zero when the session reports no tokens', () => {
    const result = parseTirionResult(unpricedResult({ input_tokens: 0, output_tokens: 0 }), 0, '', {
      env: {},
      providerProfile: 'openai_compatible'
    });

    expect(result.costUsd).toBe(0);
    expect(estimateTirionCostUsd(0, 0, {}, 'openai_compatible')).toBe(0);
  });
});

describe('runTirion', () => {
  it('builds args with provider and model', async () => {
    const calls: Array<{ file: string; args: string[]; options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number } }> = [];
    const result = await runTirion({
      prompt: 'fix it',
      cwd: '/work',
      binaryPath: 'tirion-bin',
      providerProfile: 'profile-x',
      model: 'model-x',
      timeoutMs: 1234,
      spawnFn: async (file, args, options) => {
        calls.push({ file, args, options });
        return { stdout: JSON.stringify({ outcome: { status: 'completed' } }), stderr: '', exitCode: 0 };
      }
    });

    expect(result.ok).toBe(true);
    expect(calls[0]).toEqual({
      file: 'tirion-bin',
      args: [
        '--prompt',
        'fix it',
        '--prompt-permission-mode',
        'fail-on-ask',
        '--format',
        'result-json',
        '--timeout',
        '2',
        '--build-provider-profile',
        'profile-x',
        '--build-base-model',
        'model-x'
      ],
      options: { cwd: '/work', env: expect.any(Object), timeoutMs: 1234 }
    });
  });

  it('omits provider and model flags when unset', async () => {
    let args: string[] = [];
    await runTirion({
      prompt: 'fix it',
      cwd: '/work',
      spawnFn: async (_file, nextArgs) => {
        args = nextArgs;
        return { stdout: JSON.stringify({ outcome: { status: 'completed' } }), stderr: '', exitCode: 0 };
      }
    });

    expect(args).not.toContain('--build-provider-profile');
    expect(args).not.toContain('--build-base-model');
  });

  it('returns spawn_error when spawnFn throws', async () => {
    await expect(
      runTirion({
        prompt: 'fix it',
        cwd: '/work',
        spawnFn: async () => {
          throw new Error('binary missing');
        }
      })
    ).resolves.toMatchObject({ ok: false, status: 'spawn_error', error: 'tirion spawn failed (exit 1): binary missing' });
  });

  it('redacts secrets from spawn errors', async () => {
    const result = await runTirion({
      prompt: 'fix it',
      cwd: '/work',
      spawnFn: async () => {
        throw new Error('proxy rejected Bearer ghp_secretvalue for api key sk-live-999');
      }
    });

    expect(result.error).toBe('tirion spawn failed (exit 1): proxy rejected Bearer [redacted] for api key [redacted]');
    expect(result.finalText).toBe('');
  });

  it('rounds timeout up to the next second', async () => {
    let timeoutArg = '';
    await runTirion({
      prompt: 'fix it',
      cwd: '/work',
      timeoutMs: 1001,
      spawnFn: async (_file, args) => {
        timeoutArg = args[args.indexOf('--timeout') + 1] ?? '';
        return { stdout: JSON.stringify({ outcome: { status: 'completed' } }), stderr: '', exitCode: 0 };
      }
    });

    expect(timeoutArg).toBe('2');
  });

  it('uses the default execa spawn path and parses valid stdout', async () => {
    const binary = await makeTempBinary(`#!/usr/bin/env node
console.log(JSON.stringify({ outcome: { status: 'completed' }, final_text: 'hello from tirion', session_id: 'sess-9', usage: { session: { estimated_usd_micros: 1250000, input_tokens: 3, output_tokens: 4 } }, tools: { calls: 2 } }));
`);
    const result = await runTirion({ prompt: 'fix it', cwd: process.cwd(), binaryPath: binary, timeoutMs: 1000 });

    expect(result).toMatchObject({
      ok: true,
      status: 'completed',
      finalText: 'hello from tirion',
      sessionId: 'sess-9',
      costUsd: 1.25,
      inputTokens: 3,
      outputTokens: 4,
      toolCalls: 2,
      exitCode: 0
    });
  });

  it('returns a non-zero failure result when the binary exits with garbage stdout', async () => {
    const binary = await makeTempBinary(`#!/usr/bin/env node
process.stdout.write('not json\n');
process.stderr.write('bad things\n');
process.exit(2);
`);
    const result = await runTirion({ prompt: 'fix it', cwd: process.cwd(), binaryPath: binary, timeoutMs: 1000 });

    expect(result).toMatchObject({ ok: false, status: 'unparseable', exitCode: 1 });
    expect(result.error).toMatch(/^unparseable tirion output \(exit 1\): \S+/);
    expect(result.finalText).toBe('');
  });

  it('reports the exit code and a stderr excerpt from the real spawn path', async () => {
    const binary = await makeTempBinary(`#!/usr/bin/env node
process.stdout.write('still not json');
process.stderr.write('tirion failed to plan the fix');
process.exit(9);
`);
    const result = await runTirion({ prompt: 'fix it', cwd: process.cwd(), binaryPath: binary, timeoutMs: 1000 });

    expect(result).toMatchObject({ ok: false, status: 'unparseable', exitCode: 9, costUsd: 0 });
    expect(result.error).toBe('unparseable tirion output (exit 9): tirion failed to plan the fix');
    expect(result.finalText).toBe('');
  });

  it('times out when the default spawn binary sleeps past the timeout', async () => {
    const binary = await makeTempBinary(`#!/usr/bin/env node
setTimeout(() => {}, 2000);
`);
    const result = await runTirion({ prompt: 'fix it', cwd: process.cwd(), binaryPath: binary, timeoutMs: 50 });

    expect(result).toMatchObject({ ok: false, status: 'unparseable', exitCode: 0 });
  });

  it('returns spawn_error for a nonexistent default spawn binary', async () => {
    const result = await runTirion({ prompt: 'fix it', cwd: process.cwd(), binaryPath: '/definitely/not/a/real/tirion-binary', timeoutMs: 1000 });

    expect(result).toMatchObject({ ok: false, status: 'unparseable', exitCode: 0 });
    expect(result.error).toMatch(/^unparseable tirion output \(exit 0\)/);
  });
});
