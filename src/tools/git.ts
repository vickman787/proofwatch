import { execa } from 'execa';
import { access, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

async function runGit(dir: string, args: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const result = await execa('git', args, { cwd: dir, reject: false });
  const stdout = result.stdout;
  const stderr = result.stderr;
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
    const stderr = result.stderr;
    if (!stderr?.includes('not a working tree')) {
      throw new Error(`git worktree remove failed: ${stderr || result.stdout}`);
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
      throw new Error(`git diff failed: ${committed.stderr || committed.stdout}`);
    }
    for (const line of committed.stdout.split(/\r?\n/).filter(Boolean)) files.add(line.trim());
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

/**
 * The ref a fix's diff is measured against: the merge base with the fork's base branch, so a
 * committed fix never measures as zero against HEAD, then the previous commit, then HEAD itself
 * for a repository with a single commit.
 */
export async function diffBaseRef(dir: string, refs: readonly string[] = ['origin/master', 'origin/main']): Promise<string> {
  for (const ref of refs) {
    const mergeBase = await execa('git', ['merge-base', 'HEAD', ref], { cwd: dir, reject: false });
    const sha = (mergeBase.stdout ?? '').trim();
    if ((mergeBase.exitCode ?? 0) === 0 && sha) return sha;
  }
  const previous = await execa('git', ['rev-parse', 'HEAD~1'], { cwd: dir, reject: false });
  const sha = (previous.stdout ?? '').trim();
  return (previous.exitCode ?? 0) === 0 && sha ? sha : 'HEAD';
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
  if ((committed.exitCode ?? 0) !== 0) throw new Error(`git diff failed: ${committed.stderr || committed.stdout}`);
  addNumstat(committed.stdout);
  const working = await execa('git', ['diff', '--numstat', 'HEAD'], { cwd: dir, reject: false });
  if ((working.exitCode ?? 0) !== 0) throw new Error(`git diff failed: ${working.stderr || working.stdout}`);
  addNumstat(working.stdout);
  const status = await execa('git', ['status', '--porcelain'], { cwd: dir, reject: false });
  if ((status.exitCode ?? 0) !== 0) throw new Error(`git status failed: ${status.stderr || status.stdout}`);
  for (const line of status.stdout.split(/\r?\n/).filter(Boolean)) {
    const renamed = line.slice(3).match(/^(.*) -> (.*)$/)?.[2] ?? line.slice(3).trim();
    if (!files.has(renamed)) files.set(renamed, { insertions: 0, deletions: 0 });
  }
  return {
    filesChanged: files.size,
    insertions: [...files.values()].reduce((sum, item) => sum + item.insertions, 0),
    deletions: [...files.values()].reduce((sum, item) => sum + item.deletions, 0)
  };
}

/** The committer identity Proofwatch sets on a clone that has none of its own. */
export const PROOFWATCH_GIT_NAME = 'Proofwatch';
export const PROOFWATCH_GIT_EMAIL = 'proofwatch@verdiktlabs.site';

async function gitConfigValue(dir: string, key: string): Promise<string> {
  const result = await execa('git', ['config', key], { cwd: dir, reject: false });
  return (result.exitCode ?? 0) === 0 ? (result.stdout ?? '').trim() : '';
}

/**
 * Gives `dir` a local committer identity when it has none, so a target clone with no global git
 * config can still commit. An identity that is already configured is never overwritten: a missing
 * email sets both keys, and an email without a name sets only the name.
 */
export async function ensureGitIdentity(dir: string): Promise<void> {
  if (!(await gitConfigValue(dir, 'user.email'))) {
    await runGit(dir, ['config', '--local', 'user.email', PROOFWATCH_GIT_EMAIL]);
  }
  if (!(await gitConfigValue(dir, 'user.name'))) {
    await runGit(dir, ['config', '--local', 'user.name', PROOFWATCH_GIT_NAME]);
  }
}

export async function commitAll(dir: string, message: string): Promise<string | null> {
  await ensureGitIdentity(dir);
  await runGit(dir, ['add', '-A']);
  const status = await execa('git', ['diff', '--cached', '--quiet'], { cwd: dir, reject: false });
  if ((status.exitCode ?? 0) === 0) return null;
  await runGit(dir, ['commit', '-m', message]);
  return headHash(dir);
}

function nonInteractiveEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...(env ?? process.env), GIT_TERMINAL_PROMPT: '0' };
}

export function buildPushArgs(branch: string, remote = 'origin', token?: string): string[] {
  const args: string[] = [];
  if (token) {
    args.push('-c', `http.https://github.com/.extraHeader=AUTHORIZATION: bearer ${token}`);
  }
  args.push('push', '-u', remote, branch);
  return args;
}

export function scrubSecrets(text: string, token?: string): string {
  let scrubbed = String(text ?? '');
  if (token) scrubbed = scrubbed.split(token).join('***');
  scrubbed = scrubbed.replace(/(AUTHORIZATION:\s*(?:bearer|basic)\s+)\S+/gi, '$1***');
  scrubbed = scrubbed.replace(/extraHeader=[^\r\n]*/gi, 'extraHeader=***');
  return scrubbed;
}

export interface PushBranchOptions {
  token?: string;
  env?: NodeJS.ProcessEnv;
}

export async function pushBranch(dir: string, branch: string, remote = 'origin', options: PushBranchOptions = {}): Promise<void> {
  const env = options.env ?? process.env;
  const token = (options.token ?? env.GITHUB_TOKEN)?.trim() || undefined;
  const result = await execa('git', buildPushArgs(branch, remote, token), { cwd: dir, reject: false, env: nonInteractiveEnv(env) });
  if ((result.exitCode ?? 0) !== 0) {
    throw new Error(`git push failed: ${scrubSecrets(result.stderr || result.stdout, token)}`);
  }
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function stripUrlScheme(value: string): string {
  const marker = value.indexOf('://');
  if (marker < 1) return value;
  const scheme = value.slice(0, marker);
  if (!isAsciiLetter(scheme.charCodeAt(0))) return value;
  for (let index = 1; index < scheme.length; index += 1) {
    const code = scheme.charCodeAt(index);
    const allowed = isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 43 || code === 45 || code === 46;
    if (!allowed) return value;
  }
  return value.slice(marker + 3);
}

function trimSlashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charAt(start) === '/') start += 1;
  while (end > start && value.charAt(end - 1) === '/') end -= 1;
  return value.slice(start, end);
}

export function cloneUrlForRepo(forkRepo: string): string {
  const trimmed = forkRepo.trim();
  const withoutProtocol = stripUrlScheme(trimmed);
  const at = withoutProtocol.lastIndexOf('@');
  const withoutUserInfo = at >= 0 ? withoutProtocol.slice(at + 1) : withoutProtocol;
  const hostPrefix = 'github.com/';
  const withoutHost = withoutUserInfo.slice(0, hostPrefix.length).toLowerCase() === hostPrefix
    ? withoutUserInfo.slice(hostPrefix.length)
    : withoutUserInfo;
  const gitSuffix = '.git';
  const withoutGitSuffix = withoutHost.toLowerCase().endsWith(gitSuffix) ? withoutHost.slice(0, -gitSuffix.length) : withoutHost;
  const slug = trimSlashes(withoutGitSuffix);
  if (!slug) throw new Error(`Invalid fork repo: ${forkRepo}`);
  return `https://github.com/${slug}.git`;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function remoteDefaultBranch(dir: string): Promise<string> {
  const head = await execa('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: dir, reject: false });
  const ref = (head.stdout ?? '').trim();
  if ((head.exitCode ?? 0) === 0 && ref.startsWith('origin/') && ref.length > 'origin/'.length) {
    return ref.slice('origin/'.length);
  }
  for (const candidate of ['master', 'main']) {
    const exists = await execa('git', ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${candidate}`], { cwd: dir, reject: false });
    if ((exists.exitCode ?? 0) === 0) return candidate;
  }
  throw new Error(`cannot determine the default branch for ${dir}: origin/HEAD is unset and neither origin/master nor origin/main exists`);
}

export interface EnsureTargetCloneOptions {
  cloneUrl?: (forkRepo: string) => string;
  env?: NodeJS.ProcessEnv;
}

export async function ensureTargetClone(dir: string, forkRepo: string, options: EnsureTargetCloneOptions = {}): Promise<string> {
  const env = nonInteractiveEnv(options.env);
  if (!(await pathExists(join(dir, '.git')))) {
    await mkdir(dirname(dir), { recursive: true });
    const url = (options.cloneUrl ?? cloneUrlForRepo)(forkRepo);
    const clone = await execa('git', ['clone', url, dir], { reject: false, env });
    if ((clone.exitCode ?? 0) !== 0) {
      throw new Error(`git clone failed for ${forkRepo} into ${dir}: ${scrubSecrets(clone.stderr || clone.stdout)}`);
    }
    await ensureGitIdentity(dir);
    return dir;
  }

  const fetch = await execa('git', ['fetch', '--prune', 'origin'], { cwd: dir, reject: false, env });
  if ((fetch.exitCode ?? 0) !== 0) {
    throw new Error(`git fetch failed in ${dir}: ${scrubSecrets(fetch.stderr || fetch.stdout)}`);
  }
  const branch = await remoteDefaultBranch(dir);
  const checkout = await execa('git', ['checkout', branch], { cwd: dir, reject: false, env });
  if ((checkout.exitCode ?? 0) !== 0) {
    throw new Error(`git checkout ${branch} failed in ${dir} (uncommitted work or a conflicting branch is in the way): ${scrubSecrets(checkout.stderr || checkout.stdout)}`);
  }
  const fastForward = await execa('git', ['merge', '--ff-only', `origin/${branch}`], { cwd: dir, reject: false, env });
  if ((fastForward.exitCode ?? 0) !== 0) {
    throw new Error(`cannot fast-forward ${branch} to origin/${branch} in ${dir} (local commits or conflicting changes): ${scrubSecrets(fastForward.stderr || fastForward.stdout)}`);
  }
  // An already-cloned target heals too: one cloned before the identity fix has never had one.
  await ensureGitIdentity(dir);
  return dir;
}
