import { access } from 'node:fs/promises';
import path from 'node:path';
import * as core from '@actions/core';
import * as github from '@actions/github';
import * as v from 'valibot';
import {
  Comment,
  Diff,
  Git,
  Markdown,
  PackageManager,
  Runner,
  Workspace,
  type Logger,
} from '../core/index.js';
import { parseCliArgs } from '../internal/sizeLimit.js';
import { GitHubEventPayloadSchema } from '../schemas/index.js';
import { readInputs } from './inputs.js';

function createCoreLogger(): Logger {
  return {
    info: (msg) => core.info(msg),
    warning: (msg) => core.warning(msg),
    debug: (msg) => core.debug(msg),
    group: (name, fn) => core.group(name, fn),
  };
}

export async function run(): Promise<void> {
  const logger = createCoreLogger();
  const inputs = readInputs();
  const workingDir = path.resolve(inputs.workingDirectory);
  const extraArgs = parseCliArgs(inputs.sizeLimitArgs);

  // 1. Prepare and measure HEAD
  const headPm = await PackageManager.detect(workingDir, {
    packageManager: inputs.packageManager,
    logger,
  });
  logger.info(
    `Using package manager on HEAD: ${PackageManager.format(headPm)} (source: ${headPm.source})`,
  );

  if (inputs.skipHeadSetup) {
    logger.info('Skipping install/build on HEAD (skip-head-setup: true).');
  } else {
    await Runner.prepare(workingDir, {
      installScript: inputs.installScript,
      buildScript: inputs.buildScript,
      packageManager: headPm,
      logger,
    });
  }

  const headPackages = await Workspace.discover(workingDir, {
    packages: inputs.packages,
    preferredPackageManager: headPm.source === 'default' ? undefined : headPm.name,
    logger,
  });
  logger.info(
    `Discovered ${headPackages.length} package(s) with size-limit config on HEAD: ${
      headPackages.map((p) => p.displayName).join(', ') || '(none)'
    }`,
  );
  const headMeasurements = await Runner.measure(headPackages, {
    extraArgs,
    packageManager: headPm.source === 'default' ? undefined : headPm,
    logger,
  });

  // 2. Resolve and measure BASE in an isolated git worktree
  const parsedPayload = v.safeParse(GitHubEventPayloadSchema, github.context.payload);
  const eventPayload = parsedPayload.success ? parsedPayload.output : {};

  const baseRef = await Git.resolveBaseRef(inputs.baseRef, {
    context: {
      eventName: github.context.eventName,
      payload: eventPayload,
    },
    cwd: workingDir,
    logger,
  });

  let baseMeasurements: Runner.Measurement[] | undefined;
  let resolvedBaseSha: string | undefined;

  if (baseRef) {
    await Git.withBaseWorktree(
      workingDir,
      baseRef,
      async (ctx) => {
        resolvedBaseSha = ctx.commitSha;
        const baseDirExists = await access(ctx.workingDir)
          .then(() => true)
          .catch(() => false);
        if (!baseDirExists) {
          logger.info(
            `Working directory "${inputs.workingDirectory}" does not exist on BASE (${ctx.commitSha.slice(0, 12)}); treating HEAD packages as new.`,
          );
          baseMeasurements = [];
          return;
        }

        const basePm = await PackageManager.detect(ctx.workingDir, {
          packageManager: inputs.packageManager,
          logger,
        });
        logger.info(
          `Using package manager on BASE (${ctx.commitSha.slice(0, 12)}): ${PackageManager.format(basePm)} (source: ${basePm.source})`,
        );

        await Runner.prepare(ctx.workingDir, {
          installScript: inputs.installScript,
          buildScript: inputs.buildScript,
          packageManager: basePm,
          logger,
        });

        const basePackages = await Workspace.discover(ctx.workingDir, {
          packages: inputs.packages,
          preferredPackageManager: basePm.source === 'default' ? undefined : basePm.name,
          logger,
        });
        logger.info(
          `Discovered ${basePackages.length} package(s) with size-limit config on BASE (${ctx.commitSha.slice(0, 12)}): ${
            basePackages.map((p) => p.displayName).join(', ') || '(none)'
          }`,
        );
        baseMeasurements = await Runner.measure(basePackages, {
          extraArgs,
          packageManager: basePm.source === 'default' ? undefined : basePm,
          logger,
        });
      },
      { logger },
    );
  }

  // 3. Diff & Aggregate
  const report = Diff.compare(headMeasurements, baseMeasurements, {
    baseRef: resolvedBaseSha ?? baseRef,
  });

  const isExplicitPackages =
    inputs.packages.trim() !== '' && inputs.packages.trim().toLowerCase() !== 'auto';
  const explicitPackagesUnmatched = isExplicitPackages && report.packages.length === 0;

  if (report.packages.length === 0 && !explicitPackagesUnmatched) {
    logger.warning(
      'No packages with size-limit configuration were found. Check the "packages" and "working-directory" inputs.',
    );
  }

  // 4. Write GitHub Step Summary (always, even on push events or fork PRs)
  const summaryMarkdown = Markdown.render(report, { includeMarker: false });
  await core.summary.addRaw(summaryMarkdown).write();

  // 5. Upsert PR comment if running in a PR context
  const prNumber = eventPayload.pull_request?.number;
  let prCommentId: number | undefined;

  if (prNumber !== undefined) {
    const commentMarkdown = Markdown.render(report, {
      commentId: inputs.commentId,
      includeMarker: true,
      maxLength: Markdown.MAX_COMMENT_LENGTH,
    });

    prCommentId = await Comment.upsert({
      token: inputs.githubToken,
      owner: github.context.repo.owner,
      repo: github.context.repo.repo,
      prNumber,
      commentId: inputs.commentId,
      commentMode: inputs.commentMode,
      hasChanges: report.hasChanges,
      body: commentMarkdown,
      logger,
    });
  } else {
    logger.info('Not running in a pull_request context; skipping PR comment.');
  }

  // 6. Set action outputs
  core.setOutput('passed', String(report.passed && !explicitPackagesUnmatched));
  core.setOutput('has-changes', String(report.hasChanges));
  core.setOutput('report-json', JSON.stringify(report));
  core.setOutput('pr-comment-id', prCommentId !== undefined ? String(prCommentId) : '');

  // 7. Fail if explicit packages matched nothing, or if budget exceeded and fail-on-limit is enabled
  if (explicitPackagesUnmatched) {
    core.setFailed(
      'No packages with size-limit configuration matched the explicit "packages" input.',
    );
  } else if (inputs.failOnLimit && !report.passed) {
    core.setFailed(
      `Size limit exceeded in ${report.failedEntries} of ${report.totalEntries} entr${report.totalEntries === 1 ? 'y' : 'ies'}.`,
    );
  }
}
