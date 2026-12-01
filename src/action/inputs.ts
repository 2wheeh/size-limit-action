import * as core from '@actions/core';
import * as v from 'valibot';
import type { Comment } from '../core/index.js';
import { scrubTokenInputEnv } from '../internal/env.js';
import { CommentModeSchema } from '../schemas/index.js';

export type Inputs = {
  githubToken: string;
  packages: string;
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
