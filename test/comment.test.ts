import { describe, expect, it, vi } from 'vite-plus/test';
import { Comment, Markdown, type Logger } from '../src/core/index.js';

function createMockOctokit(existingComments: Array<{ id: number; body?: string }> = []) {
  const createComment = vi.fn().mockResolvedValue({ data: { id: 999 } });
  const updateComment = vi
    .fn()
    .mockImplementation(async ({ comment_id }: { comment_id: number }) => ({
      data: { id: comment_id },
    }));
  const paginate = vi.fn().mockResolvedValue(existingComments);

  const octokit: Comment.Octokit = {
    paginate,
    rest: {
      issues: {
        listComments: vi.fn(),
        createComment,
        updateComment,
      },
    },
  };

  return { octokit, paginate, createComment, updateComment };
}

function createMockLogger(): { logger: Logger; warnings: string[] } {
  const warnings: string[] = [];
  return {
    warnings,
    logger: {
      info: () => {},
      debug: () => {},
      warning: (msg) => warnings.push(msg),
    },
  };
}

describe('Comment.upsert', () => {
  it('creates a new comment when no matching marker exists', async () => {
    const { octokit, createComment, updateComment } = createMockOctokit([
      { id: 1, body: 'unrelated review comment' },
      { id: 2, body: `${Markdown.buildMarker('other-matrix')}\nreport` },
    ]);

    const id = await Comment.upsert({
      token: 'tok',
      owner: 'acme',
      repo: 'mono',
      prNumber: 42,
      commentId: 'default',
      commentMode: 'always',
      hasChanges: true,
      body: `${Markdown.buildMarker('default')}\nnew body`,
      octokit,
    });

    expect(id).toBe(999);
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(updateComment).not.toHaveBeenCalled();
  });

  it('updates the existing comment matching the marker', async () => {
    const { octokit, createComment, updateComment } = createMockOctokit([
      { id: 77, body: `${Markdown.buildMarker('web')}\nold body` },
    ]);

    const id = await Comment.upsert({
      token: 'tok',
      owner: 'acme',
      repo: 'mono',
      prNumber: 42,
      commentId: 'web',
      commentMode: 'always',
      hasChanges: true,
      body: `${Markdown.buildMarker('web')}\nupdated body`,
      octokit,
    });

    expect(id).toBe(77);
    expect(updateComment).toHaveBeenCalledWith({
      owner: 'acme',
      repo: 'mono',
      comment_id: 77,
      body: `${Markdown.buildMarker('web')}\nupdated body`,
    });
    expect(createComment).not.toHaveBeenCalled();
  });

  it('in on-change mode: skips when no changes and no existing comment', async () => {
    const { octokit, createComment, updateComment } = createMockOctokit([]);

    const id = await Comment.upsert({
      token: 'tok',
      owner: 'acme',
      repo: 'mono',
      prNumber: 42,
      commentId: 'default',
      commentMode: 'on-change',
      hasChanges: false,
      body: 'body',
      octokit,
    });

    expect(id).toBeUndefined();
    expect(createComment).not.toHaveBeenCalled();
    expect(updateComment).not.toHaveBeenCalled();
  });

  it('in on-change mode: updates an existing comment when changes are reverted so it does not stay stale', async () => {
    const { octokit, updateComment } = createMockOctokit([
      { id: 55, body: `${Markdown.buildMarker('default')}\nstale diff` },
    ]);

    const id = await Comment.upsert({
      token: 'tok',
      owner: 'acme',
      repo: 'mono',
      prNumber: 42,
      commentId: 'default',
      commentMode: 'on-change',
      hasChanges: false,
      body: `${Markdown.buildMarker('default')}\nno changes`,
      octokit,
    });

    expect(id).toBe(55);
    expect(updateComment).toHaveBeenCalledTimes(1);
  });

  it('returns undefined and warns on HTTP 403 (fork PR read-only token)', async () => {
    const { octokit, createComment } = createMockOctokit([]);
    createComment.mockRejectedValueOnce(
      Object.assign(new Error('Resource not accessible'), { status: 403 }),
    );
    const { logger, warnings } = createMockLogger();

    const id = await Comment.upsert({
      token: 'tok',
      owner: 'acme',
      repo: 'mono',
      prNumber: 42,
      commentId: 'default',
      commentMode: 'always',
      hasChanges: true,
      body: 'body',
      octokit,
      logger,
    });

    expect(id).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('403');
  });

  it('skips completely when comment-mode is none', async () => {
    const { octokit, paginate } = createMockOctokit([]);

    const id = await Comment.upsert({
      token: 'tok',
      owner: 'acme',
      repo: 'mono',
      prNumber: 42,
      commentId: 'default',
      commentMode: 'none',
      hasChanges: true,
      body: 'body',
      octokit,
    });

    expect(id).toBeUndefined();
    expect(paginate).not.toHaveBeenCalled();
  });
});
