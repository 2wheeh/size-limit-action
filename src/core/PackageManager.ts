import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { readPackageJson } from '../internal/packageJson.js';
import {
  PackageManagerNameSchema,
  type PackageJson,
  type PackageManagerInput,
  type PackageManagerName,
} from '../schemas/index.js';
import type { Logger } from './Logger.js';

export type Name = PackageManagerName;
export type Input = PackageManagerInput;
export type YarnVariant = 'classic' | 'berry';
export type Source = 'input' | 'packageManager' | 'devEngines' | 'lockfile' | 'config' | 'default';

export type Detected = {
  name: Name;
  yarnVariant?: YarnVariant;
  hasLockfile: boolean;
  source: Source;
};

const LOCKFILES = [
  { name: 'pnpm', files: ['pnpm-lock.yaml'] },
  { name: 'bun', files: ['bun.lock', 'bun.lockb'] },
  { name: 'yarn', files: ['yarn.lock'] },
  { name: 'npm', files: ['package-lock.json', 'npm-shrinkwrap.json'] },
] as const;

const CONFIG_FILES = [
  { name: 'pnpm', files: ['pnpm-workspace.yaml'] },
  { name: 'yarn', files: ['.yarnrc.yml', '.yarnrc'] },
  { name: 'bun', files: ['bunfig.toml'] },
] as const;

const PACKAGE_MANAGER_DECLARATION = /^\^?(pnpm|npm|yarn|bun)@(.+)$/i;

type Selection = { name: Name; source: Source; versionHint?: string };

function findManifestManager(
  pkgJson: PackageJson | undefined,
  logger?: Logger,
): Selection | undefined {
  const declaration = pkgJson?.packageManager;
  if (declaration !== undefined) {
    const match = PACKAGE_MANAGER_DECLARATION.exec(declaration);
    const name = PackageManagerNameSchema.options.find(
      (option) => option === match?.[1]?.toLowerCase(),
    );
    if (name) {
      return { name, source: 'packageManager', versionHint: match?.[2] };
    }
    logger?.warning(`Invalid or unsupported package.json "packageManager" field: ${declaration}.`);
  }

  const devEnginesManager = pkgJson?.devEngines?.packageManager;
  if (devEnginesManager !== undefined) {
    const entries = Array.isArray(devEnginesManager) ? devEnginesManager : [devEnginesManager];
    for (const entry of entries) {
      const name = PackageManagerNameSchema.options.find(
        (option) => option === entry.name.toLowerCase(),
      );
      if (name) {
        return { name, source: 'devEngines', versionHint: entry.version };
      }
    }
    logger?.warning(
      'No supported package manager found in package.json "devEngines.packageManager".',
    );
  }

  return undefined;
}

function findMatchingVersionHint(
  pkgJson: PackageJson | undefined,
  targetName: Name,
): string | undefined {
  const declaration = pkgJson?.packageManager;
  const match = declaration === undefined ? null : PACKAGE_MANAGER_DECLARATION.exec(declaration);
  if (match?.[1]?.toLowerCase() === targetName) return match[2];

  const devEnginesManager = pkgJson?.devEngines?.packageManager;
  if (devEnginesManager === undefined) return undefined;
  const entries = Array.isArray(devEnginesManager) ? devEnginesManager : [devEnginesManager];
  return entries.find((entry) => entry.name.toLowerCase() === targetName)?.version;
}

async function readYarnLockHeader(dir: string): Promise<string> {
  try {
    const handle = await open(path.join(dir, 'yarn.lock'), 'r');
    try {
      const buffer = Buffer.alloc(4096);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return buffer.toString('utf8', 0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch {
    return '';
  }
}

async function detectYarnVariant(
  dir: string,
  files: Set<string>,
  versionHint?: string,
): Promise<YarnVariant> {
  if (versionHint !== undefined) {
    const major = Number(/^[~^>=v\s]*(\d+)(?:\.|$|\+)/.exec(versionHint)?.[1]);
    if (major >= 2 || versionHint.trim().toLowerCase().startsWith('berry')) return 'berry';
    if (major === 1) return 'classic';
  }

  if (['.yarnrc.yml', '.pnp.cjs', '.pnp.mjs'].some((file) => files.has(file))) return 'berry';

  if (files.has('yarn.lock')) {
    const header = await readYarnLockHeader(dir);
    if (/^__metadata:/m.test(header)) return 'berry';
  }

  return 'classic';
}

export async function detect(dir: string, options: detect.Options = {}): Promise<Detected> {
  const { packageManager = 'auto', logger } = options;
  const directoryEntries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = new Set(
    directoryEntries
      .filter((entry) => entry.isFile() || entry.isSymbolicLink())
      .map((entry) => entry.name),
  );
  const lockfiles = LOCKFILES.map(({ name, files: candidates }) => ({
    name,
    files: candidates.filter((file) => files.has(file)),
  })).filter((lock) => lock.files.length > 0);

  const pkgJson = await readPackageJson(dir);
  let selection: Selection | undefined =
    packageManager === 'auto'
      ? findManifestManager(pkgJson, logger)
      : {
          name: packageManager,
          source: 'input',
          versionHint: findMatchingVersionHint(pkgJson, packageManager),
        };

  if (!selection && lockfiles[0]) {
    selection = { name: lockfiles[0].name, source: 'lockfile' };
  }
  if (!selection) {
    const config = CONFIG_FILES.find(({ files: candidates }) =>
      candidates.some((file) => files.has(file)),
    );
    selection = config
      ? { name: config.name, source: 'config' }
      : { name: 'npm', source: 'default' };
  }

  const { name, source, versionHint } = selection;
  if (packageManager === 'auto' && lockfiles.length > 1) {
    const filenames = lockfiles.flatMap((lock) => lock.files).join(', ');
    logger?.warning(
      `Multiple package manager lockfiles found in ${dir}: ${filenames}. Using ${name}.`,
    );
  }

  const hasLockfile = lockfiles.some((lock) => lock.name === name);
  return name === 'yarn'
    ? { name, source, hasLockfile, yarnVariant: await detectYarnVariant(dir, files, versionHint) }
    : { name, source, hasLockfile };
}

export declare namespace detect {
  type Options = {
    packageManager?: Input;
    logger?: Logger;
  };
}

export function format(pm: Detected): string {
  return pm.name === 'yarn' ? `yarn (${pm.yarnVariant ?? 'classic'})` : pm.name;
}

export function resolveInstallCommand(pm: Detected): string {
  if (!pm.hasLockfile) {
    // Yarn Berry and pnpm enforce lockfiles by default in CI.
    if (pm.name === 'yarn' && pm.yarnVariant === 'berry') return 'yarn install --no-immutable';
    if (pm.name === 'pnpm') return 'pnpm install --no-frozen-lockfile';
    return `${pm.name} install`;
  }

  switch (pm.name) {
    case 'npm':
      return 'npm ci';
    case 'yarn':
      return pm.yarnVariant === 'berry'
        ? 'yarn install --immutable'
        : 'yarn install --frozen-lockfile';
    case 'pnpm':
    case 'bun':
      return `${pm.name} install --frozen-lockfile`;
  }
}

export function resolveBuildCommand(pm: Detected): string {
  return `${pm.name} run build`;
}

export function resolveSizeLimitCommand(
  pm: Detected,
  extraArgs: string[] = [],
  options: resolveSizeLimitCommand.Options = {},
): { command: string; args: string[] } {
  const args = ['size-limit', '--json', ...extraArgs.filter((arg) => arg !== '--json')];
  switch (pm.name) {
    case 'pnpm':
      return { command: 'pnpm', args: ['--silent', 'exec', ...args] };
    case 'npm':
      return { command: 'npm', args: ['exec', '--no', '--', ...args] };
    case 'yarn':
      if (pm.yarnVariant === 'berry') {
        const prefix = options.preferRootBinary
          ? ['run', '--top-level', '--binaries-only']
          : ['exec'];
        return { command: 'yarn', args: [...prefix, ...args] };
      }
      return { command: 'yarn', args: ['--silent', ...args] };
    case 'bun':
      return { command: 'bun', args: ['x', '--no-install', ...args] };
  }
}

export declare namespace resolveSizeLimitCommand {
  type Options = {
    preferRootBinary?: boolean;
  };
}
