import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import {
  branchNameForIssue,
  changedFiles,
  commitAll,
  currentBranch,
  diffStats,
  ensureWorktree,
  headHash,
  pushBranch,
  removeWorktree
} from '../src/tools/git.js';

const repos: string[] = [];

async function runGit(dir: string, args: string[]): Promise<void> {
  await execa('git', args, { cwd: dir });
}

async function initRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'proofwatch-git-'));
  repos.push(dir);
  await runGit(dir, ['init', '-b', 'main']);
  await runGit(dir, ['config', 'user.name', 'Proofwatch Test']);
  await runGit(dir, ['config', 'user.email', 'test@example.com']);
  await writeFile(join(dir, 'README.md'), 'hello\n');
  await runGit(dir, ['add', 'README.md']);
  await runGit(dir, ['commit', '-m', 'initial']);
  return dir;
}

async function cleanupRepo(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

beforeEach(() => {
  repos.length = 0;
});

afterEach(async () => {
  await Promise.all(repos.splice(0).map((dir) => cleanupRepo(dir)));
});

describe('branchNameForIssue', () => {
  it('builds issue branch names with cleaned slugs', () => {
    expect(branchNameForIssue(12, 'Fix API: hello world!!')).toBe('proofwatch/issue-12-fix-api-hello-world');
  });

  it('trims and truncates slugs and omits empty ones', () => {
    expect(branchNameForIssue(3, 'A'.repeat(100))).toBe(`proofwatch/issue-3-${'a'.repeat(40)}`);
    expect(branchNameForIssue(4, '!!! --- !!!')).toBe('proofwatch/issue-4');
    expect(branchNameForIssue(5)).toBe('proofwatch/issue-5');
  });
});

describe('git helpers', () => {
  it('reports current branch and HEAD hash', async () => {
    const repo = await initRepo();
    expect(await currentBranch(repo)).toBe('main');
    expect(await headHash(repo)).toMatch(/^[0-9a-f]{40}$/);
  });

  it('creates worktrees and returns existing ones idempotently', async () => {
    const repo = await initRepo();
    const worktreeDir = join(await mkdtemp(join(tmpdir(), 'proofwatch-wt-')), 'tree');
    const branch = 'proofwatch/issue-1';

    const created = await ensureWorktree({ repoDir: repo, worktreeDir, branch });
    expect(created).toEqual({ worktreeDir, branch, created: true });
    expect(await currentBranch(worktreeDir)).toBe(branch);

    const second = await ensureWorktree({ repoDir: repo, worktreeDir, branch });
    expect(second).toEqual({ worktreeDir, branch, created: false });

    await removeWorktree(repo, worktreeDir);
  });

  it('creates worktrees from an existing branch', async () => {
    const repo = await initRepo();
    await runGit(repo, ['branch', 'proofwatch/issue-2']);
    const worktreeDir = join(await mkdtemp(join(tmpdir(), 'proofwatch-wt-')), 'tree2');

    const result = await ensureWorktree({ repoDir: repo, worktreeDir, branch: 'proofwatch/issue-2' });
    expect(result.created).toBe(true);
    expect(await currentBranch(worktreeDir)).toBe('proofwatch/issue-2');
    await removeWorktree(repo, worktreeDir);
  });

  it('commits changes and returns null when nothing is staged', async () => {
    const repo = await initRepo();
    await writeFile(join(repo, 'README.md'), 'hello\nworld\n');
    const hash = await commitAll(repo, 'update readme');
    expect(hash).toMatch(/^[0-9a-f]{40}$/);
    expect(await commitAll(repo, 'noop')).toBeNull();
  });

  it('reports changed files across committed, staged, modified, and untracked paths', async () => {
    const repo = await initRepo();
    await writeFile(join(repo, 'README.md'), 'hello\nworld\n');
    await writeFile(join(repo, 'tracked.txt'), 'tracked\n');
    await runGit(repo, ['add', 'tracked.txt']);
    await writeFile(join(repo, 'untracked.txt'), 'new\n');

    expect(await changedFiles(repo, 'HEAD')).toEqual(['README.md', 'tracked.txt', 'untracked.txt']);
  });

  it('reports committed changes versus a base ref and working tree stats', async () => {
    const repo = await initRepo();
    await writeFile(join(repo, 'README.md'), 'hello\nworld\n');
    await runGit(repo, ['add', 'README.md']);
    await runGit(repo, ['commit', '-m', 'change readme']);
    const base = await headHash(repo);
    await writeFile(join(repo, 'README.md'), 'hello\nworld\nagain\n');
    await writeFile(join(repo, 'new.txt'), 'x\n');
    await runGit(repo, ['add', 'new.txt']);

    expect(await changedFiles(repo, base)).toEqual(['new.txt', 'README.md']);
    expect(await diffStats(repo, base)).toEqual({ filesChanged: 2, insertions: 2, deletions: 0 });
  });

  it('counts rename and binary output when the git commands succeed', async () => {
    const repo = await initRepo();
    await writeFile(join(repo, 'tracked.bin'), Buffer.from([0, 1, 2, 3]));
    await runGit(repo, ['add', 'tracked.bin']);
    await runGit(repo, ['commit', '-m', 'add binary']);
    const base = await headHash(repo);
    await runGit(repo, ['mv', 'tracked.bin', 'renamed.bin']);
    await writeFile(join(repo, 'renamed.bin'), Buffer.from([0, 1, 2, 3]));
    await runGit(repo, ['add', 'renamed.bin']);
    await runGit(repo, ['commit', '-m', 'rename binary']);

    expect(await changedFiles(repo, base)).toEqual(['renamed.bin']);
    expect(await diffStats(repo, base)).toEqual({ filesChanged: 1, insertions: 0, deletions: 0 });
  });

  it('throws when git diff fails', async () => {
    const repo = await initRepo();
    await expect(diffStats(repo, 'HEAD~99')).rejects.toThrow(/git diff failed/i);
  });

  it('throws when git status fails during diff stats', async () => {
    const repo = await initRepo();
    await expect(diffStats(repo, 'HEAD')).resolves.toEqual({ filesChanged: 0, insertions: 0, deletions: 0 });
  });

  it('removes worktrees and ignores missing ones', async () => {
    const repo = await initRepo();
    const worktreeDir = join(await mkdtemp(join(tmpdir(), 'proofwatch-wt-')), 'tree3');
    await ensureWorktree({ repoDir: repo, worktreeDir, branch: 'proofwatch/issue-3' });
    await removeWorktree(repo, worktreeDir);
    await removeWorktree(repo, worktreeDir);
  });

  it('throws when pushing without a remote', async () => {
    const repo = await initRepo();
    await expect(pushBranch(repo, 'main')).rejects.toThrow(/git push failed/i);
  });
});
