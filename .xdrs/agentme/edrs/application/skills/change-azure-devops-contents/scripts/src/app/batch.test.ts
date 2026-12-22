import { readItems, requireFields, runBatch, runBatchCommand } from './batch';
import { createWorld } from './world_mock';

describe('readItems', () => {
  it('reads the items array from the input connector', () => {
    expect(readItems([], createWorld({ input: '[{"a":1}]' }).deps)).toEqual([{ a: 1 }]);
  });

  it('passes --input to the connector and rejects invalid input with exit 2', () => {
    const world = createWorld();
    const read = jest.spyOn(world.deps.input, 'read').mockReturnValue('[]');
    readItems(['--input', 'f.json'], world.deps);
    expect(read).toHaveBeenCalledWith('f.json');
    expect(() => readItems([], createWorld({ input: '{' }).deps)).toThrow(/not valid JSON/);
    expect(() => readItems([], createWorld({ input: '{}' }).deps)).toThrow(/JSON array/);
  });
});

describe('requireFields', () => {
  it('returns the fields and names the missing ones', () => {
    expect(requireFields({ a: 'x', b: 'y' }, ['a', 'b'])).toEqual({ a: 'x', b: 'y' });
    expect(() => requireFields({ a: 'x', b: '' }, ['a', 'b', 'c'])).toThrow(/b, c/);
    expect(() => requireFields(null as never, ['a'])).toThrow(/a/);
  });
});

describe('runBatch', () => {
  it('isolates failures, keeps the index and surfaces the gh stderr', async () => {
    const world = createWorld();
    const results = await runBatch(
      [{ commentId: 'c/1' }, { ok: true }, {}],
      async (item) => {
        if (item['commentId']) throw Object.assign(new Error('x'), { stderr: 'HTTP 403\n' });
        if (item['ok']) return { status: 'verified' };
        throw new Error('plain');
      },
      world.deps,
    );
    expect(results).toEqual([
      { index: 0, commentId: 'c/1', status: 'error', error: 'HTTP 403' },
      { index: 1, status: 'verified' },
      { index: 2, status: 'error', error: 'plain' },
    ]);
  });
});

describe('runBatchCommand', () => {
  const help = {
    usage: 'tool-create [--input <items.json>]',
    examples: ['tool-create --input items.json'],
  };

  it('returns 0 for success and an empty batch, and 1 when any item failed', async () => {
    const empty = createWorld({ input: '[]' });
    expect(await runBatchCommand([], async () => ({ status: 'verified' }), empty.deps, help)).toBe(
      0,
    );
    expect(empty.stdout.join('').trim()).toBe('[]');
    const failing = createWorld({ input: '[{}]' });
    expect(
      await runBatchCommand([], async () => ({ status: 'error', error: 'e' }), failing.deps, help),
    ).toBe(1);
  });

  it.each([['--help'], ['-h']])(
    'prints usage and examples for %s, exits 0 and reads no input or item (acceptance)',
    async (flag) => {
      const world = createWorld();
      const handler = jest.fn();
      const read = jest.spyOn(world.deps.input, 'read');
      expect(await runBatchCommand([flag], handler, world.deps, help)).toBe(0);
      expect(world.stdout.join('')).toContain('Usage: tool-create [--input <items.json>]');
      expect(world.stdout.join('')).toContain('Examples:\n  tool-create --input items.json');
      expect(world.stderr).toEqual([]);
      expect(read).not.toHaveBeenCalled();
      expect(handler).not.toHaveBeenCalled();
    },
  );
});
