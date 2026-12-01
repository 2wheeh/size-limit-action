import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getExecOutput } from '@actions/exec';
import * as v from 'valibot';
import type { Logger } from './Logger.js';

const ZERO_SHA = '0000000000000000000000000000000000000000';

export const EventPayloadSchema = v.object({
  before: v.optional(v.string()),
  pull_request: v.optional(
    v.object({
      number: v.optional(v.number()),
      base: v.optional(
        v.object({
          sha: v.optional(v.string()),
          ref: v.optional(v.string()),
        }),
      ),
      head: v.optional(
        v.object({
          sha: v.optional(v.string()),
          ref: v.optional(v.string()),
        }),
      ),
    }),
  ),
});

export type EventPayload = v.InferOutput<typeof EventPayloadSchema>;

export type EventContext = {
  eventName: string;
  payload: EventPayload;
};

async function gitOutput(
  args: string[],
  cwd: string,
  allowFailure = false,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const result = await getExecOutput('git', args, {
    cwd,
    silent: true,
    ignoreReturnCode: true,
  });

  if (result.exitCode !== 0 && !allowFailure) {
    throw new Error(
      `git ${args.join(' ')} failed (exit ${result.exitCode}): ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }

  return result;
}

async function revParseCommit(ref: string, cwd: string): Promise<string | undefined> {
  const res = await gitOutput(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd, true);
  if (res.exitCode !== 0) {
    return undefined;
  }
  const sha = res.stdout.trim();
  return sha.length > 0 ? sha : undefined;
}

async function getTopLevel(cwd: string): Promise<string> {
  const res = await gitOutput(['rev-parse', '--show-toplevel'], cwd);
  return path.resolve(res.stdout.trim());
}

async function listRemotes(repoRoot: string): Promise<string[]> {
  const res = await gitOutput(['remote'], repoRoot, true);
  if (res.exitCode !== 0) {
    return [];
  }
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function resolveFetchTarget(
  baseRef: string,
  remotes: string[],
): { remote: string; refspec: string } {
  const normalized = baseRef.startsWith('refs/remotes/')
    ? baseRef.slice('refs/remotes/'.length)
    : baseRef;

  const slash = normalized.indexOf('/');
  if (slash > 0) {
    const candidateRemote = normalized.slice(0, slash);
    const branch = normalized.slice(slash + 1);
    if (remotes.includes(candidateRemote) && branch.length > 0) {
      return {
        remote: candidateRemote,
        refspec: `${branch}:refs/remotes/${candidateRemote}/${branch}`,
      };
    }
  }

  return { remote: 'origin', refspec: baseRef };
}

async function ensureCommitAvailable(
  baseRef: string,
  repoRoot: string,
  logger?: Logger,
): Promise<string> {
  const existing = await revParseCommit(baseRef, repoRoot);
  if (existing) {
    return existing;
  }

  const remotes = await listRemotes(repoRoot);
  const { remote, refspec } = resolveFetchTarget(baseRef, remotes);

  logger?.info(`Fetching base ref "${baseRef}" from ${remote} (shallow)...`);
  const fetchRes = await gitOutput(
    ['fetch', '--no-tags', '--depth=1', remote, refspec],
    repoRoot,
    true,
  );
  if (fetchRes.exitCode !== 0) {
    throw new Error(
      `Failed to fetch base ref "${baseRef}" from ${remote}: ${fetchRes.stderr.trim() || fetchRes.stdout.trim()}`,
    );
  }

  const resolved =
    (await revParseCommit(baseRef, repoRoot)) ?? (await revParseCommit('FETCH_HEAD', repoRoot));
  if (!resolved) {
    throw new Error(`Unable to resolve commit SHA for base ref "${baseRef}" after fetch.`);
  }

  return resolved;
}

/**
 * Resolves the git ref/SHA to compare against.
 *
 * Priority:
 * 1. Explicit `inputBaseRef` ("false" disables base comparison)
 * 2. Pull request events: if HEAD is the GitHub merge commit (HEAD^2 == PR head SHA),
 *    prefer HEAD^1 so we compare against the exact merged base; otherwise use PR base SHA.
 * 3. Push events: `payload.before` (ignoring all-zero initial-push SHA)
 */
export async function resolveBaseRef(
  inputBaseRef: string,
  options: resolveBaseRef.Options,
): Promise<string | undefined> {
  const { context, cwd, logger } = options;
  const trimmed = inputBaseRef.trim();
  if (trimmed.length > 0) {
    if (trimmed.toLowerCase() === 'false') {
      logger?.info('Base comparison disabled via base-ref input.');
      return undefined;
    }
    return trimmed;
  }

  const pr = context.payload.pull_request;
  if (pr?.base?.sha) {
    const prHeadSha = pr.head?.sha;
    if (prHeadSha) {
      const headParent2 = await revParseCommit('HEAD^2', cwd);
      if (headParent2 && headParent2 === prHeadSha) {
        const headParent1 = await revParseCommit('HEAD^1', cwd);
        if (headParent1) {
          logger?.debug(
            `Detected PR merge commit on HEAD; using HEAD^1 (${headParent1}) as base commit.`,
          );
          return headParent1;
        }
      }
    }
    return pr.base.sha;
  }

  if (context.eventName === 'push') {
    const before = context.payload.before?.trim();
    if (before && before !== ZERO_SHA) {
      return before;
    }
    logger?.info('No valid "before" SHA on push event; skipping base comparison.');
    return undefined;
  }

  return undefined;
}

export declare namespace resolveBaseRef {
  type Options = {
    context: EventContext;
    cwd: string;
    logger?: Logger;
  };
}

/**
 * Checks out `baseRef` in an isolated temporary git worktree, executes `fn`,
 * and guarantees worktree + directory cleanup in `finally`.
 */
export async function withBaseWorktree<T>(
  workingDirectory: string,
  baseRef: string,
  fn: (ctx: withBaseWorktree.Context) => Promise<T>,
  options: withBaseWorktree.Options = {},
): Promise<T> {
  const { logger } = options;
  const absWorkingDir = await realpath(path.resolve(workingDirectory));
  const repoRoot = await realpath(await getTopLevel(absWorkingDir));
  const relWorkingDir = path.relative(repoRoot, absWorkingDir);
  if (relWorkingDir.startsWith('..') || path.isAbsolute(relWorkingDir)) {
    throw new Error(
      `Working directory "${absWorkingDir}" is outside git repository root "${repoRoot}".`,
    );
  }

  const commitSha = await ensureCommitAvailable(baseRef, repoRoot, logger);
  const tempBase = process.env.RUNNER_TEMP || os.tmpdir();
  const tmpDir = await mkdtemp(path.join(tempBase, 'size-limit-base-'));

  let worktreeCreated = false;
  try {
    logger?.info(`Creating isolated git worktree for ${commitSha.slice(0, 12)} at ${tmpDir}`);
    await gitOutput(['worktree', 'add', '--detach', tmpDir, commitSha], repoRoot);
    worktreeCreated = true;

    const worktreeWorkingDir =
      relWorkingDir === '' || relWorkingDir === '.' ? tmpDir : path.resolve(tmpDir, relWorkingDir);

    return await fn({
      worktreeRoot: tmpDir,
      workingDir: worktreeWorkingDir,
      commitSha,
    });
  } finally {
    if (worktreeCreated) {
      const removeRes = await gitOutput(['worktree', 'remove', '--force', tmpDir], repoRoot, true);
      if (removeRes.exitCode !== 0) {
        logger?.warning(`Failed to cleanly remove worktree ${tmpDir}: ${removeRes.stderr.trim()}`);
      }
      await gitOutput(['worktree', 'prune'], repoRoot, true);
    }
    await rm(tmpDir, { recursive: true, force: true });
  }
}

export declare namespace withBaseWorktree {
  type Context = {
    worktreeRoot: string;
    workingDir: string;
    commitSha: string;
  };

  type Options = {
    logger?: Logger;
  };
}
