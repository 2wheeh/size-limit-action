import * as core from '@actions/core';
import * as v from 'valibot';
import type { Comment, PackageManager } from '../core/index.js';
import { scrubTokenInputEnv } from '../internal/env.js';
import { CommentModeSchema, PackageManagerInputSchema } from '../schemas/index.js';

export type Inputs = {
  githubToken: string;
  packages: string;
  packageManager: PackageManager.Input;
  installScript: string;
  buildScript: string;
  skipHeadSetup: boolean;
  sizeLimitArgs: string;
  baseRef: string;
  commentId: string;
  commentMode: Comment.Mode;
  failOnLimit: boolean;
  workingDirectory: string;
};

function parsePackageManager(raw: string): PackageManager.Input {
  const normalized = raw.trim().toLowerCase() || 'auto';
  const result = v.safeParse(PackageManagerInputSchema, normalized);
  if (!result.success) {
    throw new Error(
      `Invalid package-manager "${raw}". Expected one of: "auto", "pnpm", "npm", "yarn", "bun".`,
    );
  }
  return result.output;
}

function parseCommentMode(raw: string): Comment.Mode {
  const result = v.safeParse(CommentModeSchema, raw);
  if (!result.success) {
    throw new Error(
      `Invalid comment-mode "${raw}". Expected one of: "always", "on-change", "none".`,
    );
  }
  return result.output;
}

function getBooleanInputOrDefault(name: string, defaultValue: boolean): boolean {
  const raw = core.getInput(name);
  if (raw === '') {
    return defaultValue;
  }
  return core.getBooleanInput(name);
}

export function readInputs(): Inputs {
  const inputs: Inputs = {
    githubToken: core.getInput('github-token'),
    packages: core.getInput('packages') || 'auto',
    packageManager: parsePackageManager(core.getInput('package-manager')),
    installScript: core.getInput('install-script') || 'auto',
    buildScript: core.getInput('build-script') || 'auto',
    skipHeadSetup: getBooleanInputOrDefault('skip-head-setup', false),
    sizeLimitArgs: core.getInput('size-limit-args'),
    baseRef: core.getInput('base-ref'),
    commentId: core.getInput('comment-id') || 'default',
    commentMode: parseCommentMode(core.getInput('comment-mode') || 'always'),
    failOnLimit: getBooleanInputOrDefault('fail-on-limit', true),
    workingDirectory: core.getInput('working-directory') || '.',
  };

  scrubTokenInputEnv();
  return inputs;
}
