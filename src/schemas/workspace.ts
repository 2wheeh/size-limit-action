import * as v from 'valibot';

const NonEmptyTrimmedStringSchema = v.pipe(v.string(), v.trim(), v.nonEmpty());

export const PackageManagerNameSchema = v.picklist(['pnpm', 'npm', 'yarn', 'bun']);
export type PackageManagerName = v.InferOutput<typeof PackageManagerNameSchema>;

export const PackageManagerInputSchema = v.picklist(['auto', 'pnpm', 'npm', 'yarn', 'bun']);
export type PackageManagerInput = v.InferOutput<typeof PackageManagerInputSchema>;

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

const WorkspacePatternsSchema = v.pipe(
  v.array(v.fallback(v.pipe(v.string(), v.trim()), '')),
  v.transform((items) => items.filter((item) => item.length > 0)),
);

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

export const PackageJsonSchema = v.object({
  name: v.fallback(v.optional(NonEmptyTrimmedStringSchema), undefined),
  'size-limit': v.optional(v.unknown()),
  dependencies: DependenciesMapSchema,
  devDependencies: DependenciesMapSchema,
  optionalDependencies: DependenciesMapSchema,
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

export const PnpmWorkspaceSchema = v.object({
  packages: v.optional(v.fallback(WorkspacePatternsSchema, [])),
});

export const LernaJsonSchema = v.object({
  packages: v.fallback(v.optional(WorkspacePatternsSchema), undefined),
});
