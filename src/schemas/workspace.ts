import * as v from 'valibot';

const NonEmptyTrimmedStringSchema = v.pipe(v.string(), v.trim(), v.nonEmpty());

export const PackageJsonSchema = v.object({
  name: v.fallback(v.optional(NonEmptyTrimmedStringSchema), undefined),
  'size-limit': v.optional(v.unknown()),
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
  packages: v.optional(
    v.fallback(
      v.pipe(
        v.array(v.fallback(v.pipe(v.string(), v.trim()), '')),
        v.transform((items) => items.filter((item) => item.length > 0)),
      ),
      [],
    ),
  ),
});
