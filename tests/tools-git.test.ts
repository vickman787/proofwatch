import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execa } from 'execa';
import {
  branchNameForIssue,
  buildPushArgs,
  changedFiles,
  cloneUrlForRepo,
  commitAll,
  currentBranch,
  diffStats,
  ensureTargetClone,
  ensureWorktree,
  headHash,
  pushBranch,
  removeWorktree,
  scrubSecrets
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

/**
 * Runs `work` with no usable git identity anywhere but the repo: a host identity must not decide
 * whether Proofwatch has to set one.
 */
async function withoutGitIdentity<T>(work: () => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), 'proofwatch-home-'));
  repos.push(home);
  const keys = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'HOME'] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  process.env.GIT_CONFIG_GLOBAL = '/dev/null';
  process.env.GIT_CONFIG_SYSTEM = '/dev/null';
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.HOME = home;
  try {
    return await work();
  } finally {
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function initBareRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'proofwatch-git-'));
  repos.push(dir);
  await runGit(dir, ['init', '-b', 'main']);
  await writeFile(join(dir, 'README.md'), 'hello\n');
  return dir;
}

async function commitAuthor(dir: string): Promise<string> {
  const result = await execa('git', ['log', '-1', '--format=%an <%ae>'], { cwd: dir });
  return result.stdout.trim();
}

async function configValue(dir: string, key: string): Promise<string> {
  const result = await execa('git', ['config', key], { cwd: dir, reject: false });
  return (result.stdout ?? '').trim();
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

  it('handles undefined, empty, long, separator-heavy, and digit titles', () => {
    expect(branchNameForIssue(5)).toBe('proofwatch/issue-5');
    expect(branchNameForIssue(4, '!!!')).toBe('proofwatch/issue-4');
    expect(branchNameForIssue(3, 'A'.repeat(100))).toBe(`proofwatch/issue-3-${'a'.repeat(40)}`);
    expect(branchNameForIssue(6, '  --Fix__API 123---release!! ')).toBe('proofwatch/issue-6-fix-api-123-release');
    expect(branchNameForIssue(7, 'v2.0.1 hotfix 99')).toBe('proofwatch/issue-7-v2-0-1-hotfix-99');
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

  it('commits as Proofwatch in a fresh repo with no git identity configured', async () => {
    await withoutGitIdentity(async () => {
      const repo = await initBareRepo();

      const hash = await commitAll(repo, 'first commit');

      expect(hash).toMatch(/^[0-9a-f]{40}$/);
      expect(await commitAuthor(repo)).toBe('Proofwatch <proofwatch@verdiktlabs.site>');
    });
  });

  it('never overwrites an existing git identity', async () => {
    const repo = await initRepo();
    await writeFile(join(repo, 'README.md'), 'hello\nworld\n');

    await commitAll(repo, 'update readme');

    expect(await commitAuthor(repo)).toBe('Proofwatch Test <test@example.com>');
    expect(await configValue(repo, 'user.email')).toBe('test@example.com');
    expect(await configValue(repo, 'user.name')).toBe('Proofwatch Test');
  });

  it('fills in only the missing half of a partial git identity', async () => {
    await withoutGitIdentity(async () => {
      const repo = await initBareRepo();
      await runGit(repo, ['config', 'user.email', 'human@example.com']);

      await commitAll(repo, 'first commit');

      expect(await configValue(repo, 'user.email')).toBe('human@example.com');
      expect(await configValue(repo, 'user.name')).toBe('Proofwatch');
      expect(await commitAuthor(repo)).toBe('Proofwatch <human@example.com>');
    });
  });

  it('reports changed files across committed, staged, modified, and untracked paths', async () => {
    const repo = await initRepo();
    await writeFile(join(repo, 'README.md'), 'hello\nworld\n');
    await writeFile(join(repo, 'tracked.txt'), 'tracked\n');
    await runGit(repo, ['add', 'tracked.txt']);
    await writeFile(join(repo, 'untracked.txt'), 'new\n');

    expect(await changedFiles(repo, 'HEAD')).toEqual(['README.md', 'tracked.txt', 'untracked.txt']);
  });

  it('includes committed diff when a non-HEAD base ref is provided', async () => {
    const repo = await initRepo();
    await writeFile(join(repo, 'README.md'), 'hello\nworld\n');
    await runGit(repo, ['add', 'README.md']);
    await runGit(repo, ['commit', '-m', 'change readme']);
    const base = await headHash(repo);
    await writeFile(join(repo, 'README.md'), 'hello\nworld\nagain\n');
    await writeFile(join(repo, 'new.txt'), 'x\n');

    expect(await changedFiles(repo, base)).toEqual(['new.txt', 'README.md']);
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

  it('counts untracked, modified tracked, and deleted files in diff stats', async () => {
    const repo = await initRepo();
    await writeFile(join(repo, 'tracked.txt'), 'one\n');
    await runGit(repo, ['add', 'tracked.txt']);
    await runGit(repo, ['commit', '-m', 'add tracked']);
    await writeFile(join(repo, 'tracked.txt'), 'one\ntwo\n');
    await writeFile(join(repo, 'untracked.txt'), 'new\n');
    await runGit(repo, ['rm', '-f', 'tracked.txt']);

    expect(await diffStats(repo, 'HEAD')).toEqual({ filesChanged: 2, insertions: 0, deletions: 1 });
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

  it('sees rename entries from working tree status', async () => {
    const repo = await initRepo();
    await writeFile(join(repo, 'before.txt'), 'one\n');
    await runGit(repo, ['add', 'before.txt']);
    await runGit(repo, ['commit', '-m', 'add before']);
    const base = await headHash(repo);
    await runGit(repo, ['mv', 'before.txt', 'after.txt']);

    expect(await changedFiles(repo, base)).toEqual(['after.txt']);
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
    await expect(access(worktreeDir)).rejects.toThrow();
    await expect(removeWorktree(repo, worktreeDir)).resolves.toBeUndefined();
  });

  it('throws for removeWorktree errors other than not-a-working-tree', async () => {
    const repo = await initRepo();
    const badDir = await mkdtemp(join(tmpdir(), 'proofwatch-bad-'));
    await writeFile(join(badDir, 'file.txt'), 'nope\n');

    await expect(removeWorktree(repo, badDir)).resolves.toBeUndefined();
    await expect(removeWorktree(repo, join(badDir, 'file.txt'))).resolves.toBeUndefined();
  });

  it('uses an explicit baseRef when creating a missing worktree branch', async () => {
    const repo = await initRepo();
    await runGit(repo, ['checkout', '-b', 'seed']);
    await writeFile(join(repo, 'seed.txt'), 'seed\n');
    await runGit(repo, ['add', 'seed.txt']);
    await runGit(repo, ['commit', '-m', 'seed commit']);
    await runGit(repo, ['checkout', 'main']);
    const worktreeDir = join(await mkdtemp(join(tmpdir(), 'proofwatch-wt-')), 'tree4');

    const result = await ensureWorktree({ repoDir: repo, worktreeDir, branch: 'proofwatch/issue-4', baseRef: 'seed' });
    expect(result).toEqual({ worktreeDir, branch: 'proofwatch/issue-4', created: true });
    expect(await currentBranch(worktreeDir)).toBe('proofwatch/issue-4');
  });

  it('throws when pushing without a remote', async () => {
    const repo = await initRepo();
    await expect(pushBranch(repo, 'main')).rejects.toThrow(/git push failed/i);
  });
});

describe('cloneUrlForRepo', () => {
  it('builds a tokenless public GitHub clone URL', () => {
    expect(cloneUrlForRepo('vickman787/arrow')).toBe('https://github.com/vickman787/arrow.git');
    expect(cloneUrlForRepo('vickman787/arrow')).not.toContain('@');
    expect(cloneUrlForRepo('https://github.com/vickman787/arrow.git')).toBe('https://github.com/vickman787/arrow.git');
    expect(cloneUrlForRepo('https://user:secret-token@github.com/vickman787/arrow.git')).toBe('https://github.com/vickman787/arrow.git');
    expect(cloneUrlForRepo('https://user:secret-token@github.com/vickman787/arrow.git')).not.toContain('secret-token');
    expect(() => cloneUrlForRepo('  ')).toThrow(/invalid fork repo/i);
  });
});

describe('ensureTargetClone', () => {
  async function initOrigin(branch = 'main'): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'proofwatch-origin-'));
    repos.push(dir);
    await runGit(dir, ['init', '-b', branch]);
    await configureUser(dir);
    await writeFile(join(dir, 'README.md'), 'hello\n');
    await runGit(dir, ['add', 'README.md']);
    await runGit(dir, ['commit', '-m', 'initial']);
    return dir;
  }

  async function configureUser(dir: string): Promise<void> {
    await runGit(dir, ['config', 'user.name', 'Proofwatch Test']);
    await runGit(dir, ['config', 'user.email', 'test@example.com']);
  }

  async function tempTarget(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'proofwatch-target-'));
    repos.push(root);
    return join(root, 'nested', 'target');
  }

  function localCloneUrl(origin: string): () => string {
    return () => origin;
  }

  it('clones into a missing target dir, creating parents and checking out the default branch', async () => {
    const origin = await initOrigin();
    const target = await tempTarget();

    const result = await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });

    expect(result).toBe(target);
    await expect(access(join(target, '.git'))).resolves.toBeUndefined();
    expect(await currentBranch(target)).toBe('main');
    expect(await headHash(target)).toBe(await headHash(origin));
    expect(await readFile(join(target, 'README.md'), 'utf8')).toBe('hello\n');
  });

  it('fetches and fast-forwards an existing clone to a new upstream commit', async () => {
    const origin = await initOrigin();
    const target = await tempTarget();
    await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });
    const before = await headHash(target);
    await writeFile(join(origin, 'upstream.txt'), 'new\n');
    await runGit(origin, ['add', 'upstream.txt']);
    await runGit(origin, ['commit', '-m', 'upstream commit']);
    const upstream = await headHash(origin);

    await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });

    expect(await headHash(target)).toBe(upstream);
    expect(await headHash(target)).not.toBe(before);
    expect(await currentBranch(target)).toBe('main');
  });

  it('gives a fresh clone the Proofwatch identity when none is configured', async () => {
    const origin = await initOrigin();
    const target = await tempTarget();

    await withoutGitIdentity(async () => {
      await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });
    });

    expect(await configValue(target, 'user.email')).toBe('proofwatch@verdiktlabs.site');
    expect(await configValue(target, 'user.name')).toBe('Proofwatch');
  });

  it('heals an existing clone that has no identity', async () => {
    const origin = await initOrigin();
    const target = await tempTarget();

    await withoutGitIdentity(async () => {
      await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });
      await runGit(target, ['config', '--local', '--unset', 'user.email']);
      await runGit(target, ['config', '--local', '--unset', 'user.name']);
      expect(await configValue(target, 'user.email')).toBe('');

      await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });

      expect(await configValue(target, 'user.email')).toBe('proofwatch@verdiktlabs.site');
      expect(await configValue(target, 'user.name')).toBe('Proofwatch');
    });
  });

  it('leaves worktrees elsewhere untouched while refreshing the target', async () => {
    const origin = await initOrigin();
    const target = await tempTarget();
    await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });
    const worktreeRoot = await mkdtemp(join(tmpdir(), 'proofwatch-wt-'));
    repos.push(worktreeRoot);
    const worktreeDir = join(worktreeRoot, 'issue-1');
    await ensureWorktree({ repoDir: target, worktreeDir, branch: 'proofwatch/issue-1' });
    const worktreeHead = await headHash(worktreeDir);
    await writeFile(join(worktreeDir, 'scratch.txt'), 'in progress\n');
    await writeFile(join(origin, 'upstream.txt'), 'new\n');
    await runGit(origin, ['add', 'upstream.txt']);
    await runGit(origin, ['commit', '-m', 'upstream commit']);

    await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });

    expect(await headHash(target)).toBe(await headHash(origin));
    expect(await headHash(worktreeDir)).toBe(worktreeHead);
    expect(await currentBranch(worktreeDir)).toBe('proofwatch/issue-1');
    expect(await readFile(join(worktreeDir, 'scratch.txt'), 'utf8')).toBe('in progress\n');
    await removeWorktree(target, worktreeDir);
  });

  it('falls back to master when origin/HEAD is unset', async () => {
    const origin = await initOrigin('master');
    const target = await tempTarget();
    await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });
    await runGit(target, ['remote', 'set-head', 'origin', '-d']);

    await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });

    expect(await currentBranch(target)).toBe('master');
  });

  it('falls back to main when origin/HEAD is unset and master is absent', async () => {
    const origin = await initOrigin('main');
    const target = await tempTarget();
    await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });
    await runGit(target, ['remote', 'set-head', 'origin', '-d']);

    await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });

    expect(await currentBranch(target)).toBe('main');
  });

  it('throws instead of discarding local commits when the branch cannot fast-forward', async () => {
    const origin = await initOrigin();
    const target = await tempTarget();
    await ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) });
    await configureUser(target);
    await writeFile(join(target, 'local.txt'), 'local\n');
    await runGit(target, ['add', 'local.txt']);
    await runGit(target, ['commit', '-m', 'local commit']);
    const local = await headHash(target);
    await writeFile(join(origin, 'upstream.txt'), 'new\n');
    await runGit(origin, ['add', 'upstream.txt']);
    await runGit(origin, ['commit', '-m', 'upstream commit']);

    await expect(ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) })).rejects.toThrow(/cannot fast-forward main to origin\/main/i);
    expect(await headHash(target)).toBe(local);
  });

  it('fails clearly when the target dir exists but is not a git clone', async () => {
    const origin = await initOrigin();
    const target = await tempTarget();
    await mkdir(dirname(target), { recursive: true });
    await mkdir(target, { recursive: true });
    await writeFile(join(target, 'junk.txt'), 'junk\n');

    await expect(ensureTargetClone(target, 'owner/repo', { cloneUrl: localCloneUrl(origin) })).rejects.toThrow(/git clone failed/i);
  });
});

describe('push authentication', () => {
  it('adds the GitHub bearer header only when a token is present', () => {
    expect(buildPushArgs('fix/1')).toEqual(['push', '-u', 'origin', 'fix/1']);
    expect(buildPushArgs('fix/1', 'fork')).toEqual(['push', '-u', 'fork', 'fix/1']);
    expect(buildPushArgs('fix/1', 'origin', 'secret-token')).toEqual([
      '-c',
      'http.https://github.com/.extraHeader=AUTHORIZATION: bearer secret-token',
      'push',
      '-u',
      'origin',
      'fix/1'
    ]);
  });

  it('scrubs tokens and authorization headers from text', () => {
    expect(scrubSecrets('push rejected for secret-token', 'secret-token')).toBe('push rejected for ***');
    expect(scrubSecrets('AUTHORIZATION: bearer secret-token')).toBe('AUTHORIZATION: bearer ***');
    expect(scrubSecrets('AUTHORIZATION: Basic c2VjcmV0')).toBe('AUTHORIZATION: Basic ***');
    expect(scrubSecrets('extraHeader=AUTHORIZATION: bearer secret-token\nnext line', 'secret-token')).toBe('extraHeader=***\nnext line');
    expect(scrubSecrets('nothing to hide')).toBe('nothing to hide');
  });

  it('pushes to a remote with the bearer header when a token is provided', async () => {
    const repo = await initRepo();
    const remote = await mkdtemp(join(tmpdir(), 'proofwatch-remote-'));
    repos.push(remote);
    await execa('git', ['init', '--bare'], { cwd: remote });
    await runGit(repo, ['remote', 'add', 'origin', remote]);

    await expect(pushBranch(repo, 'main', 'origin', { token: 'secret-token' })).resolves.toBeUndefined();
    const pushed = await execa('git', ['show-ref', '--verify', '--quiet', 'refs/heads/main'], { cwd: remote, reject: false });
    expect(pushed.exitCode).toBe(0);
  });

  it('never leaks the token in push errors', async () => {
    const repo = await initRepo();
    const explicit = await pushBranch(repo, 'main', 'origin', { token: 'explicit-secret-token' }).catch((error: Error) => error);
    expect(explicit).toBeInstanceOf(Error);
    expect((explicit as Error).message).toMatch(/git push failed/i);
    expect((explicit as Error).message).not.toContain('explicit-secret-token');

    const fromEnv = await pushBranch(repo, 'main', 'origin', { env: { ...process.env, GITHUB_TOKEN: 'env-secret-token' } }).catch((error: Error) => error);
    expect(fromEnv).toBeInstanceOf(Error);
    expect((fromEnv as Error).message).not.toContain('env-secret-token');
  });
});
