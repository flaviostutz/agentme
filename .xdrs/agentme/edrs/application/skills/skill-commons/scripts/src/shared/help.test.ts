import { helpText, isHelpRequested, printHelpIfRequested } from './help';

describe('printHelpIfRequested', () => {
  it.each([['--help'], ['-h']])(
    'prints usage and examples for %s as first argument (happy flow)',
    (flag) => {
      const out: string[] = [];
      const printed = printHelpIfRequested(
        [flag, '--ignored'],
        'page-get --url <url>',
        { out: (text) => out.push(text) },
        'page-get --url https://example.com',
      );
      expect(printed).toBe(true);
      expect(out.join('')).toBe(
        'Usage: page-get --url <url>\n\nExamples:\n  page-get --url https://example.com\n\nOptions:\n  -h, --help  Show this help.\n',
      );
    },
  );

  it('prints nothing for other arguments, including -h used as a value (adversarial/invalid)', () => {
    const out: string[] = [];
    const output = { out: (text: string) => out.push(text) };
    expect(printHelpIfRequested([], 'u', output)).toBe(false);
    expect(printHelpIfRequested(['--body', '-h'], 'u', output)).toBe(false);
    expect(printHelpIfRequested(['--help-me'], 'u', output)).toBe(false);
    expect(out).toEqual([]);
  });

  it('omits the examples section when there are none (edge case)', () => {
    expect(helpText('tool')).toBe('Usage: tool\n\nOptions:\n  -h, --help  Show this help.\n');
    expect(isHelpRequested(['-h'])).toBe(true);
  });
});
