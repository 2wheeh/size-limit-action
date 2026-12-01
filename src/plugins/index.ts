import * as v from 'valibot';
import type { AnyPackageManagerPlugin } from '../internal/plugin.js';
import { bunPlugin } from './bun/index.js';
import { npmPlugin } from './npm/index.js';
import { pnpmPlugin } from './pnpm/index.js';
import { yarnPlugin } from './yarn/index.js';

export const BUILTIN_PLUGINS = [
  pnpmPlugin,
  bunPlugin,
  yarnPlugin,
  npmPlugin,
] as const satisfies readonly AnyPackageManagerPlugin[];

export type BuiltinPlugin = (typeof BUILTIN_PLUGINS)[number];
export type PackageManagerName = BuiltinPlugin['name'];

const names = BUILTIN_PLUGINS.map((p) => p.name) as [PackageManagerName, ...PackageManagerName[]];
export const PackageManagerNameSchema = v.picklist(names);
export const PackageManagerInputSchema = v.picklist(['auto', ...names]);
export type PackageManagerInput = v.InferOutput<typeof PackageManagerInputSchema>;

export { pnpmPlugin, bunPlugin, yarnPlugin, npmPlugin };
export type { YarnVariant } from './yarn/index.js';
