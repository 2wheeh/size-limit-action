import { getExecOutput } from '@actions/exec';
import { createSanitizedChildEnv } from '../internal/env.js';
import { hasRootBuildScript } from '../internal/packageJson.js';
import { parseSizeLimitOutput } from '../internal/sizeLimit.js';
import type { SizeLimitEntry } from '../schemas/index.js';
import type { Logger } from './Logger.js';
import type * as Workspace from './Workspace.js';

export type EntryResult = SizeLimitEntry;

export type Measurement = {
  key: string;
  displayName: string;
  relativePath: string;
  entries: EntryResult[];
};

async function runShell(command: string, cwd: string, logger?: Logger): Promise<void> {
  logger?.info(`$ ${command} (cwd: ${cwd})`);
  const isWin = process.platform === 'win32';
  const shell = isWin ? 'cmd' : 'sh';
  const shellArgs = isWin ? ['/d', '/s', '/c', command] : ['-c', command];

  const result = await getExecOutput(shell, shellArgs, {
    cwd,
    env: createSanitizedChildEnv(),
    ignoreReturnCode: true,
  });

  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim();
    throw new Error(
      `Command "${command}" failed with exit code ${result.exitCode}${detail ? `:\n${detail}` : ''}`,
    );
  }
}

/**
 * Installs dependencies and runs the build script in a pnpm workspace root.
 * Evaluated independently for head and base worktrees.
 */
export async function prepare(dir: string, options: prepare.Options): Promise<void> {
  const { installScript, buildScript, logger } = options;

  const install = installScript.trim();
  if (install.toLowerCase() !== 'false') {
    const cmd = install === '' || install === 'auto' ? 'pnpm install --frozen-lockfile' : install;
    const runInstall = () => runShell(cmd, dir, logger);
    if (logger?.group) {
      await logger.group(`Install dependencies (${dir})`, runInstall);
    } else {
      await runInstall();
    }
  }

  const build = buildScript.trim();
  if (build.toLowerCase() !== 'false') {
    let cmd: string | undefined;
    if (build === '' || build === 'auto') {
      if (await hasRootBuildScript(dir)) {
        cmd = 'pnpm run build';
      } else {
        logger?.info(`No root "build" script found in ${dir}/package.json; skipping build.`);
      }
    } else {
      cmd = build;
    }

    if (cmd) {
      const buildCmd = cmd;
      const runBuild = () => runShell(buildCmd, dir, logger);
      if (logger?.group) {
        await logger.group(`Build workspace (${dir})`, runBuild);
      } else {
        await runBuild();
      }
    }
  }
}

export declare namespace prepare {
  type Options = {
    installScript: string;
    buildScript: string;
    logger?: Logger;
  };
}

async function measureOne(
  pkg: Workspace.Package,
  extraArgs: string[],
  logger?: Logger,
): Promise<Measurement> {
  const filteredExtra = extraArgs.filter((arg) => arg !== '--json');
  const cmdArgs = ['--silent', 'exec', 'size-limit', '--json', ...filteredExtra];

  const run = async (): Promise<Measurement> => {
    logger?.info(`Measuring ${pkg.displayName} (${pkg.relativePath}, config: ${pkg.configFile})`);

    const result = await getExecOutput('pnpm', cmdArgs, {
      cwd: pkg.dir,
      env: createSanitizedChildEnv(),
      silent: true,
      ignoreReturnCode: true,
    });

    try {
      const entries = parseSizeLimitOutput(result.stdout, result.exitCode);
      logger?.info(
        `Measured ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} in ${pkg.displayName}`,
      );
      return {
        key: pkg.key,
        displayName: pkg.displayName,
        relativePath: pkg.relativePath,
        entries,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const stderr = result.stderr.trim();
      throw new Error(
        `Failed to measure package "${pkg.displayName}" (${pkg.relativePath}, exit ${result.exitCode}): ${message}${stderr ? `\nstderr:\n${stderr}` : ''}`,
      );
    }
  };

  if (logger?.group) {
    return logger.group(`Measure ${pkg.displayName}`, run);
  }
  return run();
}

/**
 * Runs `size-limit --json` sequentially in each package's directory.
 */
export async function measure(
  packages: Workspace.Package[],
  options: measure.Options = {},
): Promise<Measurement[]> {
  const { extraArgs = [], logger } = options;
  const results: Measurement[] = [];
  for (const pkg of packages) {
    results.push(await measureOne(pkg, extraArgs, logger));
  }
  return results;
}

export declare namespace measure {
  type Options = {
    extraArgs?: string[];
    logger?: Logger;
  };
}
