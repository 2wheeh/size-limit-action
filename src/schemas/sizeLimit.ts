import * as v from 'valibot';

const FiniteNumberSchema = v.pipe(v.number(), v.finite());

export const SizeLimitEntrySchema = v.object({
  name: v.string(),
  size: v.optional(FiniteNumberSchema),
  sizeLimit: v.optional(FiniteNumberSchema),
  passed: v.optional(v.boolean()),
  running: v.optional(FiniteNumberSchema),
  loading: v.optional(FiniteNumberSchema),
});

export type SizeLimitEntry = v.InferOutput<typeof SizeLimitEntrySchema>;

export const SizeLimitErrorSchema = v.object({
  error: v.string(),
});

export const SizeLimitOutputSchema = v.union([SizeLimitErrorSchema, v.array(SizeLimitEntrySchema)]);
