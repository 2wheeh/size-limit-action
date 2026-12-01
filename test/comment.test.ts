import { describe, expect, it, vi } from 'vite-plus/test';
import { Comment, Markdown, type Logger } from '../src/core/index.js';

type MockComment = {
  id: number;
  body?: string;
  user?: { login: string; type: string };
};

const BOT_USER = { login: 'github-actions[bot]', type: 'Bot' };
const HUMAN_USER = { login: 'alice', type: 'User' };

function createMockOctokit(
  existingComments: MockComment[] = [],
  options: { authenticatedLogin?: string } = {},
) {
  const createComment = vi.fn().mockResolvedValue({ data: { id: 999 } });
  const updateComment = vi
    .fn()
    .mockImplementation(async ({ comment_id }: { comment_id: number }) => ({
      data: { id: comment_id },
    }));
  const paginate = vi.fn().mockResolvedValue(existingComments);
  const getAuthenticated = options.authenticatedLogin
    ? vi.fn().mockResolvedValue({ data: { login: options.authenticatedLogin } })
    : vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('Resource not accessible'), { status: 403 }));

  const octokit: Comment.Octokit = {
    paginate,
    rest: {
      issues: {
        listComments: vi.fn(),
        createComment,
        updateComment,
      },
      users: {
        getAuthenticated,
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
      { id: 1, body: 'unrelated review comment', user: HUMAN_USER },
      { id: 2, body: `${Markdown.buildMarker('other-matrix')}\nreport`, user: BOT_USER },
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

  it('updates the existing bot comment matching the leading marker', async () => {
    const { octokit, createComment, updateComment } = createMockOctokit([
      { id: 77, body: `${Markdown.buildMarker('web')}\nold body`, user: BOT_USER },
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

  it('ignores human comments that quote or start with the marker and updates only owned bot comments', async () => {
    const marker = Markdown.buildMarker('default');
    const { octokit, createComment, updateComment } = createMockOctokit([
      { id: 10, body: `> ${marker}\n> quoted report`, user: HUMAN_USER },
      { id: 11, body: `${marker}\nhuman copied report`, user: HUMAN_USER },
      { id: 12, body: `some text before\n${marker}`, user: BOT_USER },
      { id: 77, body: `${marker}\nreal bot report`, user: BOT_USER },
    ]);

    const id = await Comment.upsert({
      token: 'tok',
      owner: 'acme',
      repo: 'mono',
      prNumber: 42,
      commentId: 'default',
      commentMode: 'always',
      hasChanges: true,
      body: `${marker}\nupdated`,
      octokit,
    });

    expect(id).toBe(77);
    expect(updateComment).toHaveBeenCalledWith({
      owner: 'acme',
      repo: 'mono',
      comment_id: 77,
      body: `${marker}\nupdated`,
    });
    expect(createComment).not.toHaveBeenCalled();
  });

  it('matches the authenticated PAT author when running with a personal access token', async () => {
    const marker = Markdown.buildMarker('default');
    const patUser = { login: 'release-bot', type: 'User' };
    const { octokit, updateComment } = createMockOctokit(
      [
        { id: 10, body: `${marker}\nby another user`, user: HUMAN_USER },
        { id: 88, body: `${marker}\nby pat user`, user: patUser },
      ],
      { authenticatedLogin: 'release-bot' },
    );

    const id = await Comment.upsert({
      token: 'pat',
      owner: 'acme',
      repo: 'mono',
      prNumber: 42,
      commentId: 'default',
      commentMode: 'always',
      hasChanges: true,
      body: `${marker}\nupdated`,
      octokit,
    });

    expect(id).toBe(88);
    expect(updateComment).toHaveBeenCalledWith({
      owner: 'acme',
      repo: 'mono',
      comment_id: 88,
      body: `${marker}\nupdated`,
    });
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
      { id: 55, body: `${Markdown.buildMarker('default')}\nstale diff`, user: BOT_USER },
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
