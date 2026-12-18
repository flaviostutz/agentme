import { enumOption, intOption, optionalString, parseArgs, requireString } from './args';

describe('parseArgs', () => {
  it('reads values and flags', () => {
    expect(parseArgs(['--pr-url', 'u', '--dry-run'])).toEqual({ 'pr-url': 'u', 'dry-run': true });
  });

  it('rejects stray arguments', () => {
    expect(() => parseArgs(['stray'])).toThrow(/unexpected argument/);
  });

  it('requireString fails with the usage text when the flag is missing', () => {
    expect(() => requireString({ x: true }, 'x', 'cmd --x <v>')).toThrow(/Usage: cmd --x <v>/);
    expect(requireString({ x: 'v' }, 'x', 'u')).toBe('v');
  });
});

describe('option helpers', () => {
  it('optionalString rejects a bare flag', () => {
    expect(optionalString({}, 'x')).toBeUndefined();
    expect(optionalString({ x: 'v' }, 'x')).toBe('v');
    expect(() => optionalString({ x: true }, 'x')).toThrow(/needs a value/);
  });

  it('intOption applies the fallback and the bounds', () => {
    const bounds = { min: 1, max: 5, fallback: 3 };
    expect(intOption({}, 'n', bounds)).toBe(3);
    expect(intOption({ n: '5' }, 'n', bounds)).toBe(5);
    for (const bad of ['0', '6', '-1', '1.5', 'x']) {
      expect(() => intOption({ n: bad }, 'n', bounds)).toThrow(/integer from 1 to 5/);
    }
  });

  it('enumOption accepts only listed values', () => {
    expect(enumOption({}, 'e', ['a', 'b'] as const)).toBeUndefined();
    expect(enumOption({ e: 'b' }, 'e', ['a', 'b'] as const)).toBe('b');
    expect(() => enumOption({ e: 'c' }, 'e', ['a', 'b'] as const)).toThrow(/one of: a, b/);
  });
});
