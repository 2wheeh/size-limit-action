import path from 'node:path';
import { getExecOutput, type ExecOptions, type ExecOutput } from '@actions/exec';
import { createSanitizedChildEnv } from '../internal/env.js';
import {
  hasPackageDependency,
  hasRootBuildScript,
  readPackageJson,
  type PackageJson,
} from '../internal/packageJson.js';
import { parseSizeLimitOutput, type SizeLimitEntry } from '../internal/sizeLimit.js';
import type { Logger } from './Logger.js';
import * as PackageManager from './PackageManager.js';
import type * as Workspace from './Workspace.js';

export type ExecFn = (
  commandLine: string,
  args?: string[],
  options?: ExecOptions,
) => Promise<ExecOutput>;

export type EntryResult = SizeLimitEntry;

export type Measurement = {
  key: string;
  displayName: string;
  relativePath: string;
  entries: EntryResult[];
};

async function runShell(
  command: string,
  cwd: string,
  exec: ExecFn,
  logger?: Logger,
): Promise<void> {
  logger?.info(`$ ${command} (cwd: ${cwd})`);
  const isWin = process.platform === 'win32';
  const shell = isWin ? 'cmd' : 'sh';
  const shellArgs = isWin ? ['/d', '/s', '/c', command] : ['-c', command];

  const result = await exec(shell, shellArgs, {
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
 * Installs dependencies and runs the build script in the workspace root.
 * Evaluated independently for head and base worktrees.
 */
export async function prepare(dir: string, options: prepare.Options): Promise<void> {
  const {
    installScript,
    buildScript,
    packageManager,
    plugins,
    exec = getExecOutput,
    logger,
  } = options;
  let detectedPm = packageManager;
  const getPm = async (): Promise<PackageManager.Detected> => {
    detectedPm ??= await PackageManager.detect(dir, { logger, plugins });
    return detectedPm;
  };

  const install = installScript.trim();
  if (install.toLowerCase() !== 'false') {
    const cmd =
      install === '' || install === 'auto'
        ? PackageManager.resolveInstallCommand(await getPm(), { plugins })
        : install;
    const runInstall = () => runShell(cmd, dir, exec, logger);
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
        cmd = PackageManager.resolveBuildCommand(await getPm(), { plugins });
      } else {
        logger?.info(`No root "build" script found in ${dir}/package.json; skipping build.`);
      }
    } else {
      cmd = build;
    }

    if (cmd) {
      const buildCmd = cmd;
      const runBuild = () => runShell(buildCmd, dir, exec, logger);
      if (logger?.group) {
        await logger.group(`Build workspace (${dir})`, runBuild);
      } else {
        await runBuild();
      }
    }
  }
}

export declare namespace prepare {
  type Options = PackageManager.PluginOptions & {
    installScript: string;
    buildScript: string;
    packageManager?: PackageManager.Detected;
    exec?: ExecFn;
    logger?: Logger;
  };
}

function resolveWorkspaceRoot(pkg: Workspace.Package): string {
  if (pkg.relativePath === '' || pkg.relativePath === '.') return path.resolve(pkg.dir);

  const upSegments = pkg.relativePath
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.')
    .map(() => '..');
  return path.resolve(pkg.dir, ...upSegments);
}

async function measureOne(
  pkg: Workspace.Package,
  { extraArgs = [], packageManager, plugins, exec = getExecOutput, logger }: measure.Options,
  rootPmCache: Map<string, Promise<PackageManager.Detected>>,
  getRootPkgJson: (rootDir: string) => Promise<PackageJson | undefined>,
): Promise<Measurement> {
  const run = async (): Promise<Measurement> => {
    logger?.info(`Measuring ${pkg.displayName} (${pkg.relativePath}, config: ${pkg.configFile})`);
    const absPkgDir = path.resolve(pkg.dir);
    const rootDir = resolveWorkspaceRoot(pkg);
    let pm = packageManager;
    if (!pm) {
      let rootDetection = rootPmCache.get(rootDir);
      if (!rootDetection) {
        rootDetection = PackageManager.detect(rootDir, { logger, plugins });
        rootPmCache.set(rootDir, rootDetection);
      }
      const rootPm = await rootDetection;
      pm =
        rootDir === absPkgDir || rootPm.source !== 'default'
          ? rootPm
          : await PackageManager.detect(absPkgDir, { logger, plugins });
    }

    let preferRootBinary = false;
    if (absPkgDir !== rootDir) {
      const childPkgJson = await readPackageJson(absPkgDir);
      preferRootBinary =
        !hasPackageDependency(childPkgJson, 'size-limit') &&
        hasPackageDependency(await getRootPkgJson(rootDir), 'size-limit');
    }
    const { command, args } = PackageManager.resolveSizeLimitCommand(pm, extraArgs, {
      plugins,
      preferRootBinary,
    });

    let result: ExecOutput | undefined;
    try {
      result = await exec(command, args, {
        cwd: pkg.dir,
        env: createSanitizedChildEnv(),
        silent: true,
        ignoreReturnCode: true,
      });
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
      const exit = result ? `, exit ${result.exitCode}` : '';
      const stderr = result?.stderr.trim();
      throw new Error(
        `Failed to measure package "${pkg.displayName}" (${pkg.relativePath}${exit}): ${message}${stderr ? `\nstderr:\n${stderr}` : ''}`,
        { cause: err },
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
  const results: Measurement[] = [];
  const rootPmCache = new Map<string, Promise<PackageManager.Detected>>();
  const rootPkgJsonCache = new Map<string, Promise<PackageJson | undefined>>();
  const getRootPkgJson = (rootDir: string): Promise<PackageJson | undefined> => {
    let rootPkgJson = rootPkgJsonCache.get(rootDir);
    if (!rootPkgJson) {
      rootPkgJson = readPackageJson(rootDir);
      rootPkgJsonCache.set(rootDir, rootPkgJson);
    }
    return rootPkgJson;
  };

  for (const pkg of packages) {
    results.push(await measureOne(pkg, options, rootPmCache, getRootPkgJson));
  }
  return results;
}

export declare namespace measure {
  type Options = PackageManager.PluginOptions & {
    extraArgs?: string[];
    packageManager?: PackageManager.Detected;
    exec?: ExecFn;
    logger?: Logger;
  };
}
