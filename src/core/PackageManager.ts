import { readDirectoryFiles } from '../internal/fs.js';
import { readPackageJson, type PackageJson } from '../internal/packageJson.js';
import type {
  AnyPackageManagerPlugin,
  DetectionSource,
  ResolvedPm,
  SizeLimitCommand,
  SizeLimitCommandContext,
} from '../internal/plugin.js';
import {
  BUILTIN_PLUGINS,
  type PackageManagerInput,
  type PackageManagerName,
  type YarnVariant,
} from '../plugins/index.js';
import type { Logger } from './Logger.js';

export {
  PackageManagerNameSchema as NameSchema,
  PackageManagerInputSchema as InputSchema,
  type YarnVariant,
} from '../plugins/index.js';

export type Name = PackageManagerName;
export type Input = PackageManagerInput;
export type Source = DetectionSource;
export type Detected = ResolvedPm & { yarnVariant?: YarnVariant };
export type PluginOptions = { plugins?: readonly AnyPackageManagerPlugin[] };

type Selection = { plugin: AnyPackageManagerPlugin; source: Source; versionHint?: string };

const PACKAGE_MANAGER_DECLARATION = /^\^?([a-z0-9-]+)@(.+)$/i;

function findPlugin(
  name: string | undefined,
  plugins: readonly AnyPackageManagerPlugin[],
): AnyPackageManagerPlugin | undefined {
  const normalized = name?.toLowerCase();
  return plugins.find((plugin) => plugin.name.toLowerCase() === normalized);
}

function requirePlugin(
  name: string,
  plugins: readonly AnyPackageManagerPlugin[],
): AnyPackageManagerPlugin {
  const plugin = findPlugin(name, plugins);
  if (!plugin) throw new Error(`No package manager plugin registered for "${name}".`);
  return plugin;
}

function findManifestManager(
  pkgJson: PackageJson | undefined,
  plugins: readonly AnyPackageManagerPlugin[],
  logger?: Logger,
): Selection | undefined {
  const declaration = pkgJson?.packageManager;
  if (declaration !== undefined) {
    const match = PACKAGE_MANAGER_DECLARATION.exec(declaration);
    const plugin = findPlugin(match?.[1], plugins);
    if (plugin) {
      return { plugin, source: 'packageManager', versionHint: match?.[2] };
    }
    logger?.warning(`Invalid or unsupported package.json "packageManager" field: ${declaration}.`);
  }

  const devEnginesManager = pkgJson?.devEngines?.packageManager;
  if (devEnginesManager !== undefined) {
    const entries = Array.isArray(devEnginesManager) ? devEnginesManager : [devEnginesManager];
    for (const entry of entries) {
      const plugin = findPlugin(entry.name, plugins);
      if (plugin) {
        return { plugin, source: 'devEngines', versionHint: entry.version };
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
  targetName: string,
): string | undefined {
  const normalizedName = targetName.toLowerCase();
  const declaration = pkgJson?.packageManager;
  if (declaration !== undefined) {
    const match = PACKAGE_MANAGER_DECLARATION.exec(declaration);
    if (match?.[1]?.toLowerCase() === normalizedName) return match[2];
  }

  const devEnginesManager = pkgJson?.devEngines?.packageManager;
  if (devEnginesManager === undefined) return undefined;

  const entries = Array.isArray(devEnginesManager) ? devEnginesManager : [devEnginesManager];
  return entries.find((entry) => entry.name.toLowerCase() === normalizedName)?.version;
}

export async function detect(dir: string, options: detect.Options = {}): Promise<Detected> {
  const { packageManager = 'auto', logger } = options;
  const plugins = options.plugins ?? BUILTIN_PLUGINS;
  const files = await readDirectoryFiles(dir);
  const lockfiles = plugins.flatMap((plugin) => {
    const found = plugin.lockfiles.filter((file) => files.has(file));
    return found.length > 0 ? [{ plugin, files: found }] : [];
  });

  const pkgJson = await readPackageJson(dir);
  let selection: Selection | undefined;
  if (packageManager === 'auto') {
    selection = findManifestManager(pkgJson, plugins, logger);
  } else {
    const plugin = requirePlugin(packageManager, plugins);
    selection = {
      plugin,
      source: 'input',
      versionHint: findMatchingVersionHint(pkgJson, plugin.name),
    };
  }

  if (!selection && lockfiles[0]) {
    selection = { plugin: lockfiles[0].plugin, source: 'lockfile' };
  }
  if (!selection) {
    const configured = plugins.find((plugin) =>
      plugin.configFiles?.some((file) => files.has(file)),
    );
    const plugin = configured ?? plugins.find((plugin) => plugin.isDefault) ?? plugins.at(-1);
    if (!plugin) throw new Error('No package manager plugins registered.');
    selection = { plugin, source: configured ? 'config' : 'default' };
  }

  const { plugin, source, versionHint } = selection;
  if (packageManager === 'auto' && lockfiles.length > 1) {
    const filenames = lockfiles.flatMap((lock) => lock.files).join(', ');
    logger?.warning(
      `Multiple package manager lockfiles found in ${dir}: ${filenames}. Using ${plugin.name}.`,
    );
  }

  const hasLockfile = lockfiles.some((lock) => lock.plugin === plugin);
  const metadata = await plugin.resolveMetadata?.({
    dir,
    files,
    hasLockfile,
    source,
    versionHint,
    logger,
  });
  return { name: plugin.name, source, hasLockfile, ...metadata };
}

export declare namespace detect {
  type Options = PluginOptions & {
    packageManager?: Input | (string & {});
    logger?: Logger;
  };
}

export function format(pm: Detected, options?: PluginOptions): string {
  const plugins = options?.plugins ?? BUILTIN_PLUGINS;
  return findPlugin(pm.name, plugins)?.format?.(pm) ?? pm.name;
}

export function resolveInstallCommand(pm: Detected, options?: PluginOptions): string {
  const plugins = options?.plugins ?? BUILTIN_PLUGINS;
  return requirePlugin(pm.name, plugins).resolveInstallCommand(pm);
}

export function resolveBuildCommand(pm: Detected, options?: PluginOptions): string {
  const plugins = options?.plugins ?? BUILTIN_PLUGINS;
  return findPlugin(pm.name, plugins)?.resolveBuildCommand?.(pm) ?? `${pm.name} run build`;
}

export function resolveSizeLimitCommand(
  pm: Detected,
  extraArgs: readonly string[] = [],
  options?: PluginOptions & SizeLimitCommandContext,
): SizeLimitCommand {
  const plugins = options?.plugins ?? BUILTIN_PLUGINS;
  const sizeLimitArgs = ['size-limit', '--json', ...extraArgs.filter((arg) => arg !== '--json')];
  return requirePlugin(pm.name, plugins).resolveSizeLimitCommand(pm, sizeLimitArgs, {
    preferRootBinary: options?.preferRootBinary,
  });
}
