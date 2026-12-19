import type { BugIssue } from '../tools/github.js';
import type { IssueLedger } from '../ledger/ledger.js';
import type { GateResult, SonarIssue } from '../tools/sonar.js';
import type { PytestRunResult } from '../tools/tests.js';
import type { DiffStats } from '../tools/git.js';

export interface TirionCallResult {
  ok: boolean;
  finalText: string;
  costUsd?: number;
  error?: string;
}

export interface CrewDeps {
  tirion: (prompt: string, cwd: string, issue: BugIssue) => Promise<TirionCallResult>;
  runSingleTest: (cwd: string, testPath: string) => Promise<PytestRunResult>;
  runSuite: (cwd: string) => Promise<PytestRunResult>;
  isCollectionError: (result: PytestRunResult) => boolean;
  ensureWorktree: (issue: BugIssue, branch: string) => Promise<string>;
  changedFiles: (cwd: string) => Promise<string[]>;
  commitAll: (cwd: string, message: string) => Promise<string | null>;
  pushBranch: (cwd: string, branch: string) => Promise<void>;
  diffStats: (cwd: string) => Promise<DiffStats>;
  findOrCreateDraftPr: (options: { branch: string; title: string; body: string }) => Promise<{ number: number; url: string; created: boolean }>;
  pollGate: (pullRequest: number) => Promise<GateResult>;
  sonarIssues: (pullRequest: number) => Promise<SonarIssue[]>;
  loadLedger: (issueNumber: number) => Promise<IssueLedger | null>;
  saveLedger: (ledger: IssueLedger) => Promise<void>;
  log: (entry: { actor: string; issue?: number; event: string; cp?: number; detail?: Record<string, unknown> }) => Promise<void>;
  spentUsd: () => number;
  recordSpend: (usd: number) => void;
}

export interface PipelineConfig {
  spendCapUsd: number;
  maxReproAttempts?: number;
  maxFixAttempts?: number;
  retry?: boolean;
}

export type PipelineOutcome = 'pr_ready' | 'not_reproducible' | 'needs_human' | 'skipped_terminal';

export interface PipelineResult {
  ledger: IssueLedger;
  outcome: PipelineOutcome;
}
