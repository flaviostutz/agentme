import { escapeMarkdown, wordCount } from './standard-text';

describe('standard text helpers', () => {
  it('escapes Markdown and flattens lines so file text stays data (acceptance)', () => {
    expect(escapeMarkdown('a *b*\n# c | `d` <e>')).toBe(String.raw`a \*b\* \# c \| \`d\` \<e\>`);
  });

  it('counts words', () => {
    expect(wordCount('  one two\nthree ')).toBe(3);
    expect(wordCount('')).toBe(0);
  });
});
