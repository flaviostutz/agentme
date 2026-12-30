import { parseCopilot } from './copilot';

const lines = (...xs: unknown[]): AsyncIterable<string> =>
  (async function* () {
    for (const x of xs) {
      yield typeof x === 'string' ? x : JSON.stringify(x);
    }
  })();

const message = (requests: unknown[], timestamp = '2026-12-19T10:00:00.000Z'): unknown => ({
  type: 'assistant.message',
  timestamp,
  data: { toolRequests: requests },
});

const request = (id: string, name: string, args: unknown): unknown => ({
  toolCallId: id,
  name,
  arguments: args,
});

const complete = (id: string, content: string, success = true): unknown => ({
  type: 'tool.execution_complete',
  data: { toolCallId: id, success, result: { content } },
});

const usageRecord = (inputTokens: number, outputTokens: number): unknown => ({
  type: 'session.usage_record',
  data: { usage: { inputTokens, outputTokens } },
});

describe('parseCopilot', () => {
  it('maps one message to one turn with its batch of calls, results and usage (happy flow)', async () => {
    const t = await parseCopilot(
      lines(
        message([
          request('a', 'view', { path: '/x/references/r.md' }),
          request('b', 'bash', { command: 'npx tsx scripts/run.ts --flag' }),
        ]),
        complete('a', 'x'.repeat(50)),
        complete('b', 'boom', false),
        usageRecord(1200, 80),
        message([request('c', 'grep', { pattern: 'p' })]),
        complete('c', ''),
        usageRecord(1500, 20),
      ),
    );
    expect(t).toMatchObject({ schemaVersion: 1, harness: 'copilot', malformedLines: 0 });
    expect(t.turns).toHaveLength(2);
    expect(t.turns[0]).toMatchObject({ index: 0, inTokens: 1200, outTokens: 80, sidechain: false });
    expect(t.turns[0].startMs).toBe(Date.parse('2026-12-19T10:00:00.000Z'));
    expect(t.turns[0].calls[0]).toMatchObject({
      tool: 'view',
      argKeys: ['path'],
      resultChars: 50,
      error: false,
      touched: ['/x/references/r.md'],
    });
    expect(t.turns[0].calls[1]).toMatchObject({
      error: true,
      touched: ['scripts/run.ts'],
    });
    expect(t.turns[1].calls[0]).toMatchObject({ empty: true, resultChars: 0 });
  });

  it('detects skill activations by the skill tool and by reading SKILL.md (acceptance)', async () => {
    const t = await parseCopilot(
      lines(
        message([request('a', 'skill', { skill: 'demo' })]),
        message([request('b', 'view', { path: '/repo/skills/other-skill/SKILL.md' })]),
        message([request('c', 'view', { path: '/repo/skills/other-skill/references/a.md' })]),
      ),
    );
    expect(t.activations).toEqual([
      { name: 'demo', turn: 0, via: 'skill-tool' },
      { name: 'other-skill', turn: 1, via: 'file-read' },
    ]);
  });

  it('hashes equal arguments equally whatever their key order (edge case)', async () => {
    const t = await parseCopilot(
      lines(
        message([
          request('a', 'grep', { pattern: 'p', path: '/a' }),
          request('b', 'grep', { path: '/a', pattern: 'p' }),
        ]),
      ),
    );
    expect(t.turns[0].calls[0].argHash).toBe(t.turns[0].calls[1].argHash);
  });

  it('counts malformed lines, skips blank ones and keeps calls without a result (invalid input)', async () => {
    const t = await parseCopilot(
      lines('not json', '', message([request('a', 'view', {})]), usageRecord(1, 1)),
    );
    expect(t.malformedLines).toBe(1);
    expect(t.turns[0].calls[0]).toMatchObject({ resultChars: 0, error: false });
  });

  it('ignores usage before any message and messages without requests (edge case)', async () => {
    const t = await parseCopilot(lines(usageRecord(9, 9), { type: 'assistant.message' }));
    expect(t.turns).toHaveLength(1);
    expect(t.turns[0]).toMatchObject({ inTokens: 0, startMs: 0, calls: [] });
  });
});
