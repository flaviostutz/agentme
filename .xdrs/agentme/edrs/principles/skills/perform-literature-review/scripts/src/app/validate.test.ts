import {
  asArray,
  asEnum,
  asObject,
  asSourceId,
  asString,
  optBoolean,
  optNumber,
  optString,
  parseJson,
} from './validate';

describe('validators', () => {
  it('accept valid values', () => {
    expect(asObject({ a: 1 }, 'w')).toEqual({ a: 1 });
    expect(asArray([1], 'w')).toEqual([1]);
    expect(asString('x', 'w')).toBe('x');
    expect(optString(undefined, 'w')).toBeUndefined();
    expect(optNumber(null, 'w')).toBeUndefined();
    expect(optNumber(3, 'w')).toBe(3);
    expect(optBoolean(undefined, 'w')).toBeUndefined();
    expect(optBoolean(false, 'w')).toBe(false);
    expect(asEnum('a', ['a', 'b'] as const, 'w')).toBe('a');
    expect(asSourceId('S12', 'w')).toBe('S12');
    expect(parseJson('{"a":1}', 'f')).toEqual({ a: 1 });
  });

  it.each([
    [() => asObject([], 'w'), /object/],
    [() => asArray({}, 'w'), /array/],
    [() => asString(' ', 'w'), /non-empty/],
    [() => optNumber('1', 'w'), /number/],
    [() => optBoolean('yes', 'w'), /true or false/],
    [() => asEnum('c', ['a'] as const, 'w'), /one of: a/],
    [() => asSourceId('X1', 'w'), /S12/],
    [() => parseJson('{', 'f'), /not valid JSON/],
  ])('reject invalid value %#', (call, pattern) => {
    expect(call).toThrow(pattern);
  });
});
