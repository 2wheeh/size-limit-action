import * as v from 'valibot';

const NonEmptyTrimmedStringSchema = v.pipe(v.string(), v.trim(), v.nonEmpty());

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

export const PackageJsonSchema = v.object({
  name: v.fallback(v.optional(NonEmptyTrimmedStringSchema), undefined),
  'size-limit': v.optional(v.unknown()),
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
