import { call, trace, turn } from './world_mock';
import { parseTrace } from './trace';

const valid = (): Record<string, unknown> =>
  structuredClone(
    trace([turn(0, [call('Read')])], [{ name: 'a', turn: 0, via: 'skill-tool' }]),
  ) as unknown as Record<string, unknown>;

describe('parseTrace', () => {
  it('accepts a valid neutral trace (smoke)', () => {
    expect(parseTrace(JSON.stringify(valid())).turns).toHaveLength(1);
  });

  it.each([
    ['not json', 'not json {', 'not valid JSON'],
    ['wrong schema version', JSON.stringify({ ...valid(), schemaVersion: 2 }), 'schemaVersion'],
    ['missing harness', JSON.stringify({ ...valid(), harness: 1 }), 'harness'],
    ['turns not array', JSON.stringify({ ...valid(), turns: {} }), 'arrays'],
    ['array root', '[]', 'schemaVersion'],
  ])('rejects %s with exit-2 message (adversarial/invalid)', (_n, text, msg) => {
    expect(() => parseTrace(text)).toThrow(msg);
  });

  it('rejects structurally broken turns, calls and activations (adversarial/invalid)', () => {
    const t = valid() as {
      turns: Record<string, unknown>[];
      activations: Record<string, unknown>[];
    };
    const broken = (mut: (x: typeof t) => void): string => {
      const c = structuredClone(t);
      mut(c);
      return JSON.stringify(c);
    };
    expect(() =>
      parseTrace(
        broken((x) => {
          x.turns[0].index = 5;
        }),
      ),
    ).toThrow('index');
    expect(() =>
      parseTrace(
        broken((x) => {
          x.turns[0].inTokens = -1;
        }),
      ),
    ).toThrow('startMs');
    expect(() =>
      parseTrace(
        broken((x) => {
          x.turns[0].calls = 'no';
        }),
      ),
    ).toThrow('calls must be an array');
    expect(() =>
      parseTrace(
        broken((x) => {
          (x.turns[0].calls as Record<string, unknown>[])[0].tool = 1;
        }),
      ),
    ).toThrow('tool');
    expect(() =>
      parseTrace(
        broken((x) => {
          (x.turns[0].calls as Record<string, unknown>[])[0].error = 'x';
        }),
      ),
    ).toThrow('booleans');
    expect(() =>
      parseTrace(
        broken((x) => {
          (x.turns[0].calls as Record<string, unknown>[])[0].argKeys = 'x';
        }),
      ),
    ).toThrow('arrays');
    expect(() =>
      parseTrace(
        broken((x) => {
          x.activations[0].via = 'magic';
        }),
      ),
    ).toThrow('activations[0]');
  });
});
