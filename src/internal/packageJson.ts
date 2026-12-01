import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as v from 'valibot';

const NonEmptyTrimmedStringSchema = v.pipe(v.string(), v.trim(), v.nonEmpty());

export const WorkspacePatternsSchema = v.pipe(
  v.array(v.fallback(v.pipe(v.string(), v.trim()), '')),
  v.transform((items) => items.filter((item) => item.length > 0)),
);

const DevEngineEntrySchema = v.object({
  name: NonEmptyTrimmedStringSchema,
  version: v.fallback(v.optional(NonEmptyTrimmedStringSchema), undefined),
});

const DevEnginesPackageManagerSchema = v.union([
  DevEngineEntrySchema,
  v.pipe(
    v.array(v.unknown()),
    v.transform((items) =>
      items.flatMap((item) => {
        const result = v.safeParse(DevEngineEntrySchema, item);
        return result.success ? [result.output] : [];
      }),
    ),
  ),
]);

const PackageJsonWorkspacesSchema = v.union([
  WorkspacePatternsSchema,
  v.pipe(
    v.object({
      packages: v.optional(v.fallback(WorkspacePatternsSchema, [])),
    }),
    v.transform((obj) => obj.packages ?? []),
  ),
]);

const DependenciesMapSchema = v.fallback(v.optional(v.record(v.string(), v.unknown())), undefined);

const PackageJsonSchema = v.object({
  name: v.fallback(v.optional(NonEmptyTrimmedStringSchema), undefined),
  'size-limit': v.optional(v.unknown()),
  packageManager: v.fallback(v.optional(NonEmptyTrimmedStringSchema), undefined),
  devEngines: v.fallback(
    v.optional(
      v.object({
        packageManager: v.fallback(v.optional(DevEnginesPackageManagerSchema), undefined),
      }),
    ),
    undefined,
  ),
  workspaces: v.fallback(v.optional(PackageJsonWorkspacesSchema), undefined),
  dependencies: DependenciesMapSchema,
  devDependencies: DependenciesMapSchema,
  optionalDependencies: DependenciesMapSchema,
  scripts: v.fallback(
    v.optional(
      v.object({
        build: v.fallback(v.optional(NonEmptyTrimmedStringSchema), undefined),
      }),
    ),
    undefined,
  ),
});

export type PackageJson = v.InferOutput<typeof PackageJsonSchema>;

export function hasPackageDependency(
  pkgJson: PackageJson | undefined,
  dependencyName: string,
): boolean {
  return [pkgJson?.dependencies, pkgJson?.devDependencies, pkgJson?.optionalDependencies].some(
    (dependencies) => dependencies !== undefined && Object.hasOwn(dependencies, dependencyName),
  );
}

export async function readPackageJson(dir: string): Promise<PackageJson | undefined> {
  const pkgJsonPath = path.join(dir, 'package.json');
  try {
    const raw = await readFile(pkgJsonPath, 'utf8');
    const result = v.safeParse(PackageJsonSchema, JSON.parse(raw));
    return result.success ? result.output : undefined;
  } catch {
    return undefined;
  }
}

export async function hasRootBuildScript(dir: string): Promise<boolean> {
  const pkgJson = await readPackageJson(dir);
  return pkgJson?.scripts?.build !== undefined;
}
