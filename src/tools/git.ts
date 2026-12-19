import { execa } from 'execa';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

async function runGit(dir: string, args: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const result = await execa('git', args, { cwd: dir, reject: false });
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  if ((result.exitCode ?? 0) !== 0) {
    throw new Error(`git ${args[0]} failed: ${stderr || stdout}`);
  }
  return { stdout, stderr, exitCode: result.exitCode ?? 0 };
}

function cleanSlug(title: string): string {
  let slug = '';
  let pendingDash = false;
  for (const char of title.toLowerCase()) {
    const isAlphaNumeric = (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9');
    if (isAlphaNumeric) {
      if (pendingDash && slug.length < 40) {
        slug += '-';
      }
      if (slug.length < 40) slug += char;
      pendingDash = false;
      continue;
    }
    if (slug.length > 0) pendingDash = true;
  }
  return slug.endsWith('-') ? slug.slice(0, -1) : slug;
}

export function branchNameForIssue(issueNumber: number, title?: string): string {
  const base = `proofwatch/issue-${issueNumber}`;
  if (!title) return base;
  const slug = cleanSlug(title);
  return slug ? `${base}-${slug}` : base;
}

export interface WorktreeResult {
  worktreeDir: string;
  branch: string;
  created: boolean;
}

async function branchExists(repoDir: string, branch: string): Promise<boolean> {
  const result = await execa('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], {
    cwd: repoDir,
    reject: false
  });
  return (result.exitCode ?? 0) === 0;
}

async function worktreeHasBranch(worktreeDir: string, branch: string): Promise<boolean> {
  const result = await execa('git', ['-C', worktreeDir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
    reject: false
  });
  return (result.exitCode ?? 0) === 0 && (result.stdout ?? '').trim() === branch;
}

export async function ensureWorktree(options: { repoDir: string; worktreeDir: string; branch: string; baseRef?: string }): Promise<WorktreeResult> {
  await mkdir(dirname(options.worktreeDir), { recursive: true });
  if (await worktreeHasBranch(options.worktreeDir, options.branch)) {
    return { worktreeDir: options.worktreeDir, branch: options.branch, created: false };
  }

  const exists = await branchExists(options.repoDir, options.branch);
  if (!exists) {
    await runGit(options.repoDir, ['worktree', 'add', '-b', options.branch, options.worktreeDir, options.baseRef ?? 'HEAD']);
  } else {
    await runGit(options.repoDir, ['worktree', 'add', options.worktreeDir, options.branch]);
  }
  return { worktreeDir: options.worktreeDir, branch: options.branch, created: true };
}

export async function removeWorktree(repoDir: string, worktreeDir: string): Promise<void> {
  const result = await execa('git', ['worktree', 'remove', '--force', worktreeDir], { cwd: repoDir, reject: false });
  if ((result.exitCode ?? 0) !== 0) {
    const stderr = result.stderr ?? '';
    if (!stderr.includes('not a working tree')) {
      throw new Error(`git worktree remove failed: ${stderr || result.stdout || 'unknown error'}`);
    }
  }
}

export async function currentBranch(dir: string): Promise<string> {
  const result = await runGit(dir, ['branch', '--show-current']);
  return result.stdout.trim();
}

export async function headHash(dir: string): Promise<string> {
  const result = await runGit(dir, ['rev-parse', 'HEAD']);
  return result.stdout.trim();
}

export async function changedFiles(dir: string, baseRef?: string): Promise<string[]> {
  const files = new Set<string>();
  if (baseRef && baseRef !== 'HEAD') {
    const committed = await execa('git', ['diff', '--name-only', `${baseRef}...HEAD`], { cwd: dir, reject: false });
    if ((committed.exitCode ?? 0) !== 0) {
      throw new Error(`git diff failed: ${committed.stderr || committed.stdout || 'unknown error'}`);
    }
    for (const line of (committed.stdout ?? '').split(/\r?\n/).filter(Boolean)) files.add(line.trim());
  }
  const status = await runGit(dir, ['status', '--porcelain']);
  for (const line of status.stdout.split(/\r?\n/).filter(Boolean)) {
    const pathPart = line.slice(3);
    const renameMatch = pathPart.match(/^(.*) -> (.*)$/);
    files.add((renameMatch?.[2] ?? pathPart).trim());
  }
  return [...files].sort((a, b) => a.localeCompare(b));
}

export interface DiffStats {
  filesChanged: number;
  insertions: number;
  deletions: number;
}

export async function diffStats(dir: string, baseRef: string): Promise<DiffStats> {
  const files = new Map<string, { insertions: number; deletions: number }>();
  const addNumstat = (output: string): void => {
    for (const line of output.split(/\r?\n/).filter(Boolean)) {
      const [ins, del, file] = line.split('\t');
      if (!file) continue;
      const insertions = ins === '-' ? 0 : Number(ins);
      const deletions = del === '-' ? 0 : Number(del);
      const existing = files.get(file) ?? { insertions: 0, deletions: 0 };
      existing.insertions += Number.isFinite(insertions) ? insertions : 0;
      existing.deletions += Number.isFinite(deletions) ? deletions : 0;
      files.set(file, existing);
    }
  };
  const committed = await execa('git', ['diff', '--numstat', `${baseRef}...HEAD`], { cwd: dir, reject: false });
  if ((committed.exitCode ?? 0) !== 0) throw new Error(`git diff failed: ${committed.stderr || committed.stdout || 'unknown error'}`);
  addNumstat(committed.stdout ?? '');
  const working = await execa('git', ['diff', '--numstat', 'HEAD'], { cwd: dir, reject: false });
  if ((working.exitCode ?? 0) !== 0) throw new Error(`git diff failed: ${working.stderr || working.stdout || 'unknown error'}`);
  addNumstat(working.stdout ?? '');
  const status = await execa('git', ['status', '--porcelain'], { cwd: dir, reject: false });
  if ((status.exitCode ?? 0) !== 0) throw new Error(`git status failed: ${status.stderr || status.stdout || 'unknown error'}`);
  for (const line of (status.stdout ?? '').split(/\r?\n/).filter(Boolean)) {
    const renamed = line.slice(3).match(/^(.*) -> (.*)$/)?.[2] ?? line.slice(3).trim();
    if (!files.has(renamed)) files.set(renamed, { insertions: 0, deletions: 0 });
  }
  return {
    filesChanged: files.size,
    insertions: [...files.values()].reduce((sum, item) => sum + item.insertions, 0),
    deletions: [...files.values()].reduce((sum, item) => sum + item.deletions, 0)
  };
}

export async function commitAll(dir: string, message: string): Promise<string | null> {
  await runGit(dir, ['add', '-A']);
  const status = await execa('git', ['diff', '--cached', '--quiet'], { cwd: dir, reject: false });
  if ((status.exitCode ?? 0) === 0) return null;
  await runGit(dir, ['commit', '-m', message]);
  return headHash(dir);
}

export async function pushBranch(dir: string, branch: string, remote = 'origin'): Promise<void> {
  const result = await execa('git', ['push', '-u', remote, branch], { cwd: dir, reject: false });
  if ((result.exitCode ?? 0) !== 0) {
    throw new Error(`git push failed: ${result.stderr || result.stdout || 'unknown error'}`);
  }
}
