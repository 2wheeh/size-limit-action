import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { glob } from 'tinyglobby';
import * as v from 'valibot';
import { pathExists } from '../internal/fs.js';
import { readPackageJson, WorkspacePatternsSchema } from '../internal/packageJson.js';
import type { AnyPackageManagerPlugin } from '../internal/plugin.js';
import { BUILTIN_PLUGINS } from '../plugins/index.js';
import type { Logger } from './Logger.js';

const LernaJsonSchema = v.object({
  packages: v.fallback(v.optional(WorkspacePatternsSchema), undefined),
});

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
  plugins: readonly AnyPackageManagerPlugin[],
  preferredPackageManager?: string,
): Promise<string[] | undefined> {
  const normalizedPreferred = preferredPackageManager?.toLowerCase();
  const preferred = plugins.find((plugin) => plugin.name.toLowerCase() === normalizedPreferred);
  const preferredPatterns = await preferred?.readWorkspacePatterns?.(rootDir);
  if (preferredPatterns !== undefined) return preferredPatterns;

  const packageJsonPatterns = (await readPackageJson(rootDir))?.workspaces;
  if (packageJsonPatterns === undefined) {
    for (const plugin of plugins) {
      if (plugin === preferred) continue;
      const patterns = await plugin.readWorkspacePatterns?.(rootDir);
      if (patterns !== undefined) return patterns;
    }
    return readLernaPatterns(rootDir);
  }

  if (preferredPackageManager === undefined) {
    for (const plugin of plugins) {
      if (!plugin.readWorkspacePatterns) continue;
      for (const lockfile of plugin.lockfiles) {
        if (await pathExists(path.join(rootDir, lockfile))) {
          const patterns = await plugin.readWorkspacePatterns(rootDir);
          if (patterns !== undefined) return patterns;
          break;
        }
      }
    }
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
  ignore: string[],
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
      ignore,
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
  const plugins = options.plugins ?? BUILTIN_PLUGINS;
  const absRoot = path.resolve(rootDir);
  const trimmedInput = packagesInput.trim();
  const isAuto = trimmedInput === '' || trimmedInput === 'auto';
  const ignore = [
    '**/node_modules/**',
    '**/.git/**',
    ...plugins.flatMap((p) => p.ignoreGlobs ?? []),
  ];

  let candidateDirs: string[];

  if (isAuto) {
    const workspacePatterns = await readWorkspacePatterns(
      absRoot,
      plugins,
      preferredPackageManager,
    );
    if (workspacePatterns === undefined) {
      candidateDirs = [absRoot];
    } else {
      candidateDirs = await resolveCandidateDirectories(absRoot, workspacePatterns, true, ignore);
    }
  } else {
    const customPatterns = parsePackagesInput(trimmedInput);
    candidateDirs = await resolveCandidateDirectories(absRoot, customPatterns, false, ignore);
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
    preferredPackageManager?: string;
    plugins?: readonly AnyPackageManagerPlugin[];
    logger?: Logger;
  };
}
