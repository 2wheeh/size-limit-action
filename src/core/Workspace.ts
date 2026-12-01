import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { glob } from 'tinyglobby';
import * as v from 'valibot';
import { parse as parseYaml } from 'yaml';
import { readPackageJson } from '../internal/packageJson.js';
import { LernaJsonSchema, PnpmWorkspaceSchema } from '../schemas/index.js';
import type { Logger } from './Logger.js';

/**
 * All standalone config file names supported by `size-limit` (via lilconfig).
 * Order mirrors `packages/size-limit/get-config.js`.
 */
export const CONFIG_FILES = [
  '.size-limit.json',
  '.size-limit.jsonc',
  '.size-limit',
  '.size-limit.js',
  '.size-limit.mjs',
  '.size-limit.cjs',
  '.size-limit.ts',
  '.size-limit.mts',
  '.size-limit.cts',
] as const;

export type Package = {
  /** Stable identifier used to match packages across base and head */
  key: string;
  /** Human-readable name (package.json#name or relative path) */
  displayName: string;
  /** POSIX-normalized path relative to monorepo root ('.' for root) */
  relativePath: string;
  /** Absolute path to the package directory */
  dir: string;
  /** Matched size-limit config file name (e.g. '.size-limit.json' or 'package.json') */
  configFile: string;
};

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function findConfig(dir: string): Promise<string | undefined> {
  const pkgJson = await readPackageJson(dir);
  if (pkgJson && pkgJson['size-limit'] !== undefined && pkgJson['size-limit'] !== null) {
    return 'package.json';
  }

  for (const configFile of CONFIG_FILES) {
    if (await pathExists(path.join(dir, configFile))) {
      return configFile;
    }
  }

  return undefined;
}

async function readPnpmWorkspacePatterns(rootDir: string): Promise<string[] | undefined> {
  const workspacePath = path.join(rootDir, 'pnpm-workspace.yaml');
  if (!(await pathExists(workspacePath))) {
    return undefined;
  }

  const raw = await readFile(workspacePath, 'utf8');
  const result = v.safeParse(PnpmWorkspaceSchema, parseYaml(raw));
  return result.success ? (result.output.packages ?? []) : [];
}

async function readLernaPatterns(rootDir: string): Promise<string[] | undefined> {
  try {
    const raw = await readFile(path.join(rootDir, 'lerna.json'), 'utf8');
    const result = v.safeParse(LernaJsonSchema, JSON.parse(raw));
    return result.success ? result.output.packages : undefined;
  } catch {
    return undefined;
  }
}

async function readWorkspacePatterns(
  rootDir: string,
  preferredPackageManager: discover.Options['preferredPackageManager'],
): Promise<string[] | undefined> {
  if (preferredPackageManager === 'pnpm') {
    return (
      (await readPnpmWorkspacePatterns(rootDir)) ??
      (await readPackageJson(rootDir))?.workspaces ??
      (await readLernaPatterns(rootDir))
    );
  }

  const packageJsonPatterns = (await readPackageJson(rootDir))?.workspaces;
  if (packageJsonPatterns === undefined) {
    return (await readPnpmWorkspacePatterns(rootDir)) ?? (await readLernaPatterns(rootDir));
  }

  if (
    preferredPackageManager === undefined &&
    (await pathExists(path.join(rootDir, 'pnpm-lock.yaml')))
  ) {
    return (await readPnpmWorkspacePatterns(rootDir)) ?? packageJsonPatterns;
  }

  return packageJsonPatterns;
}

function normalizeRelativePath(rootDir: string, targetDir: string): string {
  const rel = path.relative(rootDir, targetDir);
  if (rel === '' || rel === '.') {
    return '.';
  }
  return rel.split(path.sep).join('/');
}

function parsePackagesInput(packagesInput: string): string[] {
  return packagesInput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

async function resolveCandidateDirectories(
  rootDir: string,
  patterns: string[],
  includeRootByDefault: boolean,
): Promise<string[]> {
  const resolved = new Set<string>();
  const globPatterns: string[] = [];
  let rootExplicitlyIncluded = false;
  let rootExplicitlyExcluded = false;

  for (const rawPattern of patterns) {
    const negated = rawPattern.startsWith('!');
    const raw = negated ? rawPattern.slice(1).trim() : rawPattern;
    const normalized = raw.replace(/^\.\//, '').replace(/\/+$/, '');

    if (normalized === '' || normalized === '.') {
      if (negated) {
        rootExplicitlyExcluded = true;
      } else {
        rootExplicitlyIncluded = true;
      }
    } else {
      globPatterns.push(negated ? `!${normalized}` : normalized);
    }
  }

  if ((rootExplicitlyIncluded || includeRootByDefault) && !rootExplicitlyExcluded) {
    resolved.add(path.resolve(rootDir));
  }

  const hasPositiveGlob = globPatterns.some((p) => !p.startsWith('!'));
  if (hasPositiveGlob) {
    const matches = await glob(globPatterns, {
      cwd: rootDir,
      onlyDirectories: true,
      expandDirectories: false,
      absolute: true,
      dot: false,
      ignore: ['**/node_modules/**', '**/.git/**', '**/.yarn/**'],
    });
    for (const match of matches) {
      resolved.add(path.resolve(match));
    }
  }

  return [...resolved].sort((a, b) => {
    const relA = normalizeRelativePath(rootDir, a);
    const relB = normalizeRelativePath(rootDir, b);
    if (relA === '.') return -1;
    if (relB === '.') return 1;
    return relA.localeCompare(relB);
  });
}

/**
 * Discovers all workspace packages (or the root package in single-package repos)
 * that define a size-limit configuration.
 */
export async function discover(
  rootDir: string,
  options: discover.Options = {},
): Promise<Package[]> {
  const { packages: packagesInput = 'auto', preferredPackageManager, logger } = options;
  const absRoot = path.resolve(rootDir);
  const trimmedInput = packagesInput.trim();
  const isAuto = trimmedInput === '' || trimmedInput === 'auto';

  let candidateDirs: string[];

  if (isAuto) {
    const workspacePatterns = await readWorkspacePatterns(absRoot, preferredPackageManager);
    if (workspacePatterns === undefined) {
      candidateDirs = [absRoot];
    } else {
      candidateDirs = await resolveCandidateDirectories(absRoot, workspacePatterns, true);
    }
  } else {
    const customPatterns = parsePackagesInput(trimmedInput);
    candidateDirs = await resolveCandidateDirectories(absRoot, customPatterns, false);
  }

  const discovered: Package[] = [];

  for (const dir of candidateDirs) {
    const configFile = await findConfig(dir);
    const relativePath = normalizeRelativePath(absRoot, dir);

    if (!configFile) {
      if (!isAuto) {
        logger?.warning(`No size-limit config found in "${relativePath}"; skipping.`);
      }
      continue;
    }

    const pkgJson = await readPackageJson(dir);
    const displayName = pkgJson?.name ?? relativePath;

    discovered.push({
      key: displayName,
      displayName,
      relativePath,
      dir,
      configFile,
    });
  }

  // Disambiguate duplicate keys (e.g. two packages declaring the same name)
  const keyCounts = new Map<string, number>();
  for (const pkg of discovered) {
    keyCounts.set(pkg.key, (keyCounts.get(pkg.key) ?? 0) + 1);
  }

  for (const pkg of discovered) {
    if ((keyCounts.get(pkg.key) ?? 0) > 1) {
      logger?.warning(
        `Duplicate package name "${pkg.key}" detected at "${pkg.relativePath}"; using relative path as key.`,
      );
      pkg.key = pkg.relativePath;
      pkg.displayName = `${pkg.displayName} (${pkg.relativePath})`;
    }
  }

  return discovered;
}

export declare namespace discover {
  type Options = {
    packages?: string;
    preferredPackageManager?: 'pnpm' | 'npm' | 'yarn' | 'bun';
    logger?: Logger;
  };
}
