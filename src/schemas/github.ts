import * as v from 'valibot';

export const CommentModeSchema = v.pipe(
  v.string(),
  v.trim(),
  v.toLowerCase(),
  v.picklist(['always', 'on-change', 'none']),
);

export type CommentMode = v.InferOutput<typeof CommentModeSchema>;

export const GitHubEventPayloadSchema = v.object({
  before: v.optional(v.string()),
  pull_request: v.optional(
    v.object({
      number: v.optional(v.number()),
      base: v.optional(
        v.object({
          sha: v.optional(v.string()),
          ref: v.optional(v.string()),
        }),
      ),
      head: v.optional(
        v.object({
          sha: v.optional(v.string()),
          ref: v.optional(v.string()),
        }),
      ),
    }),
  ),
});

export type GitHubEventPayload = v.InferOutput<typeof GitHubEventPayloadSchema>;

export const HttpErrorSchema = v.object({
  status: v.number(),
});
