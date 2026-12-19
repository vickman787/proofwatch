import { afterEach, describe, expect, it } from 'vitest';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseTirionResult, resolveTirionSettings, runTirion } from '../src/tools/tirion.js';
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

describe('resolveTirionSettings', () => {
  it('uses config defaults when env is empty', () => {
    expect(resolveTirionSettings(baseConfig, {})).toEqual({ binaryPath: 'tirion', model: 'gpt-5.4-mini' });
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
      })
    ).toEqual({ binaryPath: 'tirion', providerProfile: 'config-profile', model: 'config-model' });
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

  it('returns unparseable when stdout has no JSON', () => {
    expect(parseTirionResult('hello world', 2)).toMatchObject({
      ok: false,
      status: 'unparseable',
      finalText: '',
      costUsd: 0,
      error: 'unparseable tirion output',
      exitCode: 2
    });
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
    ).resolves.toMatchObject({ ok: false, status: 'spawn_error', error: 'binary missing' });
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

    expect(result).toMatchObject({ ok: false, status: 'unparseable', error: 'unparseable tirion output', exitCode: 1 });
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
    expect(result.error).toBe('unparseable tirion output');
  });
});
