import * as github from '@actions/github';
import * as v from 'valibot';
import type { Logger } from './Logger.js';
import * as Markdown from './Markdown.js';

export const ModeSchema = v.pipe(
  v.string(),
  v.trim(),
  v.toLowerCase(),
  v.picklist(['always', 'on-change', 'none']),
);

export type Mode = v.InferOutput<typeof ModeSchema>;

const HttpErrorSchema = v.object({
  status: v.number(),
});

export type Octokit = {
  paginate: <T>(
    fn: unknown,
    params: { owner: string; repo: string; issue_number: number; per_page?: number },
  ) => Promise<T[]>;
  rest: {
    issues: {
      listComments: unknown;
      createComment: (params: {
        owner: string;
        repo: string;
        issue_number: number;
        body: string;
      }) => Promise<{ data: { id: number } }>;
      updateComment: (params: {
        owner: string;
        repo: string;
        comment_id: number;
        body: string;
      }) => Promise<{ data: { id: number } }>;
    };
    users?: {
      getAuthenticated?: () => Promise<{ data: { login: string } }>;
    };
  };
};

type IssueComment = {
  id: number;
  body?: string | null;
  user?: {
    login?: string | null;
    type?: string | null;
  } | null;
};

function getHttpStatus(error: unknown): number | undefined {
  const parsed = v.safeParse(HttpErrorSchema, error);
  return parsed.success ? parsed.output.status : undefined;
}

async function resolveAuthenticatedLogin(octokit: Octokit): Promise<string | undefined> {
  if (!octokit.rest.users?.getAuthenticated) {
    return undefined;
  }
  try {
    const { data } = await octokit.rest.users.getAuthenticated();
    return data.login || undefined;
  } catch {
    // Installation tokens (e.g. GITHUB_TOKEN / GitHub App) cannot call /user (HTTP 403)
    return undefined;
  }
}

function hasLeadingMarker(body: string | null | undefined, marker: string): boolean {
  return typeof body === 'string' && body.trimStart().startsWith(marker);
}

function isOwnedComment(comment: IssueComment, authenticatedLogin: string | undefined): boolean {
  const user = comment.user;
  if (!user) {
    return false;
  }
  if (authenticatedLogin) {
    return user.login === authenticatedLogin;
  }
  return user.type === 'Bot' || user.login === 'github-actions[bot]';
}

/**
 * Creates or updates a PR comment identified by a hidden HTML marker.
 *
 * - Paginates all PR comments so long threads never create duplicates.
 * - In `on-change` mode: skips creating a new comment when there are no changes,
 *   but updates an existing comment so stale diffs are not left behind.
 * - On HTTP 403 (e.g. fork PRs with read-only GITHUB_TOKEN), logs a warning and
 *   returns `undefined` instead of failing the workflow.
 */
export async function upsert(params: upsert.Parameters): Promise<number | undefined> {
  const { token, owner, repo, prNumber, commentId, commentMode, hasChanges, body, logger } = params;

  if (commentMode === 'none') {
    logger?.info('PR commenting disabled (comment-mode: none).');
    return undefined;
  }

  if (!token && !params.octokit) {
    logger?.warning('No github-token provided; skipping PR comment.');
    return undefined;
  }

  const octokit: Octokit = params.octokit ?? (github.getOctokit(token) as unknown as Octokit);
  const marker = Markdown.buildMarker(commentId);

  try {
    const authenticatedLogin = await resolveAuthenticatedLogin(octokit);
    const comments = await octokit.paginate<IssueComment>(octokit.rest.issues.listComments, {
      owner,
      repo,
      issue_number: prNumber,
      per_page: 100,
    });

    const existing = comments.find(
      (c) => hasLeadingMarker(c.body, marker) && isOwnedComment(c, authenticatedLogin),
    );

    if (commentMode === 'on-change' && !hasChanges && !existing) {
      logger?.info(
        'No bundle size changes detected and no prior comment exists; skipping comment.',
      );
      return undefined;
    }

    if (existing) {
      logger?.info(`Updating existing PR comment #${existing.id} (marker: ${commentId}).`);
      const updated = await octokit.rest.issues.updateComment({
        owner,
        repo,
        comment_id: existing.id,
        body,
      });
      return updated.data.id;
    }

    logger?.info(`Creating PR comment on #${prNumber} (marker: ${commentId}).`);
    const created = await octokit.rest.issues.createComment({
      owner,
      repo,
      issue_number: prNumber,
      body,
    });
    return created.data.id;
  } catch (error) {
    const status = getHttpStatus(error);
    if (status === 403) {
      logger?.warning(
        'Insufficient permissions to write PR comment (HTTP 403 — common on fork PRs). Report has still been written to the Job Summary.',
      );
      return undefined;
    }
    throw error;
  }
}

export declare namespace upsert {
  type Parameters = {
    token: string;
    owner: string;
    repo: string;
    prNumber: number;
    commentId: string;
    commentMode: Mode;
    hasChanges: boolean;
    body: string;
    octokit?: Octokit;
    logger?: Logger;
  };
}
