import { readFile } from 'node:fs/promises';
import { z } from 'zod';

export const ProofwatchConfigSchema = z.object({
  forkRepo: z
    .string()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'must be in owner/repo format'),
  issueLabel: z.string().default('bug'),
  maxIssuesPerNight: z.number().int().min(1).max(50).default(15),
  spendCapUsd: z.number().positive().default(20),
  reportBy: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a valid 24-hour time in HH:MM format')
    .default('06:00'),
  sonarProjectKey: z.string(),
  model: z.string().default('fortytwo:deepseek/deepseek-v4.1-flash-1017'),
  tirionModel: z.string().default('gpt-5.4-mini'),
  tirionBinary: z.string().default('tirion'),
  tirionProviderProfile: z.string().optional(),
  ledgerDir: z.string().default('.proofwatch/ledger'),
  logDir: z.string().default('logs')
});

export type ProofwatchConfig = z.infer<typeof ProofwatchConfigSchema>;

export function parseConfig(raw: unknown): ProofwatchConfig {
  const result = ProofwatchConfigSchema.safeParse(raw);
  if (result.success) {
    return result.data;
  }

  const details = result.error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `${path}: ${issue.message}`;
    })
    .join('; ');

  throw new Error(`Invalid Proofwatch config: ${details}`);
}

export async function loadConfig(path = 'proofwatch.config.json'): Promise<ProofwatchConfig> {
  let contents: string;

  try {
    contents = await readFile(path, 'utf8');
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Config file not found at ${path}. Create it from the scaffold spec before running Proofwatch.`);
    }
    throw error;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(contents);
  } catch (error: unknown) {
    throw new Error(`Invalid JSON in ${path}: ${error instanceof Error ? error.message : 'Unknown parse error'}`);
  }

  return parseConfig(raw);
}
