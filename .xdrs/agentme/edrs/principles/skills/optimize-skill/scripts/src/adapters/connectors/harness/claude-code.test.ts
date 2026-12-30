import { parseClaudeCode } from './claude-code';

const lines = (...xs: unknown[]): AsyncIterable<string> =>
  (async function* () {
    for (const x of xs) {
      yield typeof x === 'string' ? x : JSON.stringify(x);
    }
  })();

const usage = {
  input_tokens: 5,
  cache_creation_input_tokens: 10,
  cache_read_input_tokens: 85,
  output_tokens: 40,
};

const asst = (id: string, block: unknown, extra: Record<string, unknown> = {}): unknown => ({
  type: 'assistant',
  timestamp: '2026-12-08T10:30:29.322Z',
  message: { id, usage, content: [block] },
  ...extra,
});

const use = (id: string, name: string, input: unknown): unknown => ({
  type: 'tool_use',
  id,
  name,
  input,
});

const result = (id: string, content: unknown, isError = false): unknown => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
});

describe('parseClaudeCode', () => {
  it('counts tokens once when streamed chunks share one message id (model doubt)', async () => {
    const t = await parseClaudeCode(
      lines(
        asst('m1', { type: 'thinking', thinking: '' }),
        asst('m1', { type: 'text', text: 'hi' }),
        asst('m1', use('t1', 'Read', { file_path: '/a/b.ts' })),
      ),
    );
    expect(t.turns).toHaveLength(1);
    expect(t.turns[0]).toMatchObject({ inTokens: 100, outTokens: 40, sidechain: false });
  });

  it('groups tool calls of one message id into one batch and maps results (happy flow)', async () => {
    const t = await parseClaudeCode(
      lines(
        asst('m1', use('a', 'Read', { file_path: '/x/references/r.md' })),
        asst('m1', use('b', 'Bash', { command: 'npx tsx scripts/run.ts --flag' })),
        result('a', 'x'.repeat(50)),
        result('b', [{ type: 'text', text: 'boom' }], true),
        result('zzz', 'orphan result is ignored'),
      ),
    );
    expect(t.turns[0].calls).toHaveLength(2);
    expect(t.turns[0].calls[0]).toMatchObject({
      tool: 'Read',
      resultChars: 50,
      error: false,
      touched: ['/x/references/r.md'],
    });
    expect(t.turns[0].calls[1]).toMatchObject({
      error: true,
      resultChars: 4,
      touched: ['scripts/run.ts'],
      argKeys: ['command'],
    });
    expect(JSON.stringify(t)).not.toContain('--flag');
  });

  it('flags empty results (edge case)', async () => {
    const t = await parseClaudeCode(
      lines(
        asst('m1', use('a', 'Grep', { pattern: 'p' })),
        result('a', 'No matches found'),
        asst('m2', use('b', 'Read', {})),
        result('b', '[]'),
      ),
    );
    expect(t.turns.map((x) => x.calls[0].empty)).toEqual([true, true]);
  });

  it('detects activations via Skill call, Read and cat of SKILL.md but not globs (edge case)', async () => {
    const t = await parseClaudeCode(
      lines(
        asst('m1', use('a', 'Skill', { skill: 'refine-plan-mode' })),
        asst('m2', use('b', 'Read', { file_path: '/p/skills/get-x/SKILL.md' })),
        asst(
          'm3',
          use('c', 'Bash', {
            command: 'cat .xdrs/a/skills/foo-bar/SKILL.md && ls .xdrs/*/skills/*/SKILL.md',
          }),
        ),
        asst('m4', use('d', 'Bash', { command: 'ls /p/skills/zed/SKILL.md' })),
        asst('m5', use('e', 'Read', { file_path: '/p/notes.md' })),
      ),
    );
    expect(t.activations).toEqual([
      { name: 'refine-plan-mode', turn: 0, via: 'skill-tool' },
      { name: 'get-x', turn: 1, via: 'file-read' },
      { name: 'foo-bar', turn: 2, via: 'file-read' },
    ]);
  });

  it('skips and counts malformed and truncated lines (adversarial/invalid)', async () => {
    const t = await parseClaudeCode(
      lines('{not json', '', '{"type":"assis', asst('m1', use('a', 'Read', {})), {
        type: 'progress',
      }),
    );
    expect(t.malformedLines).toBe(2);
    expect(t.turns).toHaveLength(1);
  });

  it('marks sidechain turns, tolerates a missing usage, id and timestamp (edge case)', async () => {
    const t = await parseClaudeCode(
      lines({
        type: 'assistant',
        uuid: 'u1',
        isSidechain: true,
        message: { content: [use('a', 'Read', null)] },
      }),
    );
    expect(t.turns[0]).toMatchObject({ sidechain: true, inTokens: 0, outTokens: 0, startMs: 0 });
  });
});
