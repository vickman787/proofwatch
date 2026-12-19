import { describe, expect, it } from 'vitest';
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
      resolveTirionSettings({ ...baseConfig, tirionProviderProfile: 'config-profile' }, { PROOFWATCH_TIRION_BINARY: '' })
    ).toEqual({ binaryPath: 'tirion', providerProfile: 'config-profile', model: 'gpt-5.4-mini' });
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

  it('maps a timed out spawn failure to timeout', async () => {
    const result = await runTirion({
      prompt: 'fix it',
      cwd: '/work',
      spawnFn: async () => {
        throw Object.assign(new Error('timed out'), { timedOut: true });
      }
    });

    expect(result).toMatchObject({ ok: false, status: 'spawn_error', exitCode: 1 });
  });
});
