import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { Git } from '../src/core/index.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function createTempGitRepo(): Promise<{ dir: string; baseSha: string; headSha: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sla-git-test-'));
  tempDirs.push(dir);

  await git(['init', '-b', 'main'], dir);
  await git(['config', 'user.email', 'test@example.com'], dir);
  await git(['config', 'user.name', 'Test User'], dir);

  await mkdir(path.join(dir, 'workspace'), { recursive: true });
  await writeFile(path.join(dir, 'workspace/data.txt'), 'base-version', 'utf8');
  await git(['add', '.'], dir);
  await git(['commit', '-m', 'base commit'], dir);
  const baseSha = await git(['rev-parse', 'HEAD'], dir);

  await writeFile(path.join(dir, 'workspace/data.txt'), 'head-version', 'utf8');
  await git(['add', '.'], dir);
  await git(['commit', '-m', 'head commit'], dir);
  const headSha = await git(['rev-parse', 'HEAD'], dir);

  return { dir, baseSha, headSha };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('Git.resolveBaseRef', () => {
  it('honors explicit base-ref and disables on false/none', async () => {
    const { dir, baseSha } = await createTempGitRepo();
    const context = { eventName: 'push', payload: { before: baseSha } };

    expect(await Git.resolveBaseRef('origin/main', { context, cwd: dir })).toBe('origin/main');
    expect(await Git.resolveBaseRef('false', { context, cwd: dir })).toBeUndefined();
    expect(await Git.resolveBaseRef('NONE', { context, cwd: dir })).toBeUndefined();
  });

  it('ignores all-zero SHA on initial push events', async () => {
    const { dir } = await createTempGitRepo();
    const context = {
      eventName: 'push',
      payload: { before: '0000000000000000000000000000000000000000' },
    };

    expect(await Git.resolveBaseRef('', { context, cwd: dir })).toBeUndefined();
  });

  it('resolves pull_request base sha', async () => {
    const { dir, baseSha, headSha } = await createTempGitRepo();
    const context = {
      eventName: 'pull_request',
      payload: {
        pull_request: {
          base: { sha: baseSha },
          head: { sha: headSha },
        },
      },
    };

    expect(await Git.resolveBaseRef('', { context, cwd: dir })).toBe(baseSha);
  });
});

describe('Git.withBaseWorktree', () => {
  it('checks out base commit in an isolated worktree, preserves nested working-directory, and cleans up', async () => {
    const { dir, baseSha } = await createTempGitRepo();
    const nestedWorkingDir = path.join(dir, 'workspace');

    let capturedWorktreeRoot = '';
    const observed = await Git.withBaseWorktree(nestedWorkingDir, baseSha, async (ctx) => {
      capturedWorktreeRoot = ctx.worktreeRoot;
      const content = await readFile(path.join(ctx.workingDir, 'data.txt'), 'utf8');
      return { commitSha: ctx.commitSha, content };
    });

    expect(observed).toEqual({
      commitSha: baseSha,
      content: 'base-version',
    });

    // Head working tree remains untouched
    expect(await readFile(path.join(nestedWorkingDir, 'data.txt'), 'utf8')).toBe('head-version');

    // Temporary worktree directory was cleaned up
    await expect(access(capturedWorktreeRoot)).rejects.toThrow();
  });

  it('resolves base worktree subpath correctly even when working-directory goes through a symlink', async () => {
    const { dir, baseSha } = await createTempGitRepo();
    const linkParent = await mkdtemp(path.join(os.tmpdir(), 'sla-git-symlink-'));
    tempDirs.push(linkParent);
    const repoLink = path.join(linkParent, 'repo-link');
    await symlink(dir, repoLink, 'dir');

    const symlinkedWorkingDir = path.join(repoLink, 'workspace');
    const observed = await Git.withBaseWorktree(symlinkedWorkingDir, baseSha, async (ctx) => {
      const content = await readFile(path.join(ctx.workingDir, 'data.txt'), 'utf8');
      return {
        workingDirInsideWorktree: ctx.workingDir.startsWith(ctx.worktreeRoot),
        content,
      };
    });

    expect(observed).toEqual({
      workingDirInsideWorktree: true,
      content: 'base-version',
    });
  });

  it('allows handling a working-directory added on HEAD that does not exist on BASE', async () => {
    const { dir, baseSha } = await createTempGitRepo();
    const newFrontendDir = path.join(dir, 'frontend');
    await mkdir(newFrontendDir, { recursive: true });
    await writeFile(path.join(newFrontendDir, 'index.txt'), 'new-app', 'utf8');
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'add frontend directory'], dir);

    const existsOnBase = await Git.withBaseWorktree(newFrontendDir, baseSha, async (ctx) => {
      return access(ctx.workingDir)
        .then(() => true)
        .catch(() => false);
    });

    expect(existsOnBase).toBe(false);
  });

  it('fetches origin/<branch> cleanly in a shallow single-branch clone', async () => {
    const { dir: sourceDir, baseSha } = await createTempGitRepo();
    // Create a feature branch in source repo while main stays at baseSha
    await git(['checkout', '-b', 'feature'], sourceDir);
    await git(['branch', '-f', 'main', baseSha], sourceDir);

    const shallowParent = await mkdtemp(path.join(os.tmpdir(), 'sla-git-shallow-'));
    tempDirs.push(shallowParent);
    const cloneDir = path.join(shallowParent, 'clone');

    // Shallow clone ONLY the feature branch so origin/main does not exist locally
    await git(
      [
        'clone',
        '--depth=1',
        '--single-branch',
        '--branch',
        'feature',
        `file://${sourceDir}`,
        cloneDir,
      ],
      shallowParent,
    );

    const observed = await Git.withBaseWorktree(
      path.join(cloneDir, 'workspace'),
      'origin/main',
      async (ctx) => ({
        commitSha: ctx.commitSha,
        content: await readFile(path.join(ctx.workingDir, 'data.txt'), 'utf8'),
      }),
    );

    expect(observed).toEqual({
      commitSha: baseSha,
      content: 'base-version',
    });
  });
});
