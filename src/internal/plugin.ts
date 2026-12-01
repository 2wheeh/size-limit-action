import type { Logger } from './logger.js';

export type DetectionSource =
  | 'input'
  | 'packageManager'
  | 'devEngines'
  | 'lockfile'
  | 'config'
  | 'default';

export type ResolveMetadataContext = {
  dir: string;
  files: ReadonlySet<string>;
  hasLockfile: boolean;
  source: DetectionSource;
  versionHint?: string;
  logger?: Logger;
};

export type ResolvedPm<
  TName extends string = string,
  TMeta extends Record<string, unknown> = Record<string, unknown>,
> = {
  name: TName;
  hasLockfile: boolean;
  source: DetectionSource;
} & Partial<TMeta>;

export type SizeLimitCommand = {
  command: string;
  args: string[];
};

export type SizeLimitCommandContext = { preferRootBinary?: boolean };

export type PackageManagerPlugin<
  TName extends string = string,
  TMeta extends Record<string, unknown> = Record<string, never>,
> = {
  readonly name: TName;
  readonly lockfiles: readonly string[];
  readonly configFiles?: readonly string[];
  readonly ignoreGlobs?: readonly string[];
  readonly isDefault?: boolean;
  resolveMetadata?(ctx: ResolveMetadataContext): Promise<TMeta> | TMeta;
  readWorkspacePatterns?(rootDir: string): Promise<string[] | undefined>;
  format?(pm: ResolvedPm<TName, TMeta>): string;
  resolveInstallCommand(pm: ResolvedPm<TName, TMeta>): string;
  resolveBuildCommand?(pm: ResolvedPm<TName, TMeta>): string;
  resolveSizeLimitCommand(
    pm: ResolvedPm<TName, TMeta>,
    sizeLimitArgs: readonly string[],
    context?: SizeLimitCommandContext,
  ): SizeLimitCommand;
};

export type AnyPackageManagerPlugin = PackageManagerPlugin<string, Record<string, unknown>>;

export function definePlugin<
  const TName extends string,
  TMeta extends Record<string, unknown> = Record<string, never>,
>(plugin: PackageManagerPlugin<TName, TMeta>): PackageManagerPlugin<TName, TMeta> {
  return plugin;
}
