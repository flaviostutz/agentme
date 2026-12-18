import { createWorld, field } from './world_mock';
import { prCommentCreate, prCommentReply, prThreadStatusSet } from './pr-handlers';

const prUrl = 'https://dev.azure.com/acme/proj/_git/repo/pullrequest/7';
const thread = (over: object = {}) => ({
  id: 3,
  status: 'active',
  comments: [{ id: 1, content: 'first' }],
  ...over,
});

describe('prCommentReply', () => {
  it('replies, reads back and returns the discussion url', async () => {
    const world = createWorld({ threads: [thread()] });
    const result = await prCommentReply(
      { prUrl, commentId: 'thread-comment/3.1', body: 'hi' },
      world.deps,
    );
    expect(result).toEqual({
      commentId: 'thread-comment/3.1',
      status: 'verified',
      url: 'https://dev.azure.com/acme/proj/_git/repo/pullrequest/7?discussionId=3',
    });
    expect(world.bodies).toEqual([{ content: 'hi', parentCommentId: 1, commentType: 1 }]);
  });

  it('is idempotent when the reply already exists', async () => {
    const world = createWorld({ threads: [thread({ comments: [{ id: 2, content: 'hi' }] })] });
    const result = await prCommentReply(
      { prUrl, commentId: 'thread-comment/3.1', body: 'hi' },
      world.deps,
    );
    expect(result.status).toBe('already-present');
    expect(world.bodies).toEqual([]);
  });

  it('reports a write that is missing on read-back', async () => {
    const world = createWorld({ threads: [thread()], dropWrites: true });
    const result = await prCommentReply(
      { prUrl, commentId: 'thread-comment/3.1', body: 'hi' },
      world.deps,
    );
    expect(result.status).toBe('error');
  });

  it('rejects a malformed comment id', async () => {
    const world = createWorld();
    await expect(
      prCommentReply({ prUrl, commentId: '12', body: 'hi' }, world.deps),
    ).rejects.toThrow(/thread-comment/);
  });
});

describe('prCommentCreate', () => {
  it('creates a general thread then reads it back', async () => {
    const world = createWorld();
    const result = await prCommentCreate({ prUrl, body: 'note' }, world.deps);
    expect(result.status).toBe('verified');
    expect(result['url']).toMatch(/discussionId=1$/);
  });

  it('is idempotent for an existing general thread and ignores code threads', async () => {
    const world = createWorld({
      threads: [
        thread({ threadContext: {}, comments: [{ id: 1, content: 'note' }] }),
        thread({ id: 4, comments: [{ id: 1, content: 'note' }] }),
      ],
    });
    const result = await prCommentCreate({ prUrl, body: 'note' }, world.deps);
    expect(result).toMatchObject({ status: 'already-present' });
    expect(result['url']).toMatch(/discussionId=4$/);
  });

  it('reports a dropped write', async () => {
    const world = createWorld({ dropWrites: true });
    expect(await field(prCommentCreate({ prUrl, body: 'note' }, world.deps), 'status')).toBe(
      'error',
    );
  });
});

describe('prThreadStatusSet', () => {
  it('sets and verifies the status', async () => {
    const world = createWorld({ threads: [thread()] });
    expect(
      await field(
        prThreadStatusSet({ prUrl, commentId: 'thread-comment/3.1', status: 'fixed' }, world.deps),
        'status',
      ),
    ).toBe('verified');
  });

  it('is idempotent when the status already matches', async () => {
    const world = createWorld({ threads: [thread({ status: 'fixed' })] });
    expect(
      await field(
        prThreadStatusSet({ prUrl, commentId: 'thread-comment/3.1', status: 'fixed' }, world.deps),
        'status',
      ),
    ).toBe('already-present');
  });

  it('rejects unknown statuses and reports dropped writes', async () => {
    const world = createWorld({ threads: [thread()], dropWrites: true });
    await expect(
      prThreadStatusSet({ prUrl, commentId: 'thread-comment/3.1', status: 'nope' }, world.deps),
    ).rejects.toThrow(/status must be/);
    expect(
      await field(
        prThreadStatusSet({ prUrl, commentId: 'thread-comment/3.1', status: 'closed' }, world.deps),
        'status',
      ),
    ).toBe('error');
  });
});
